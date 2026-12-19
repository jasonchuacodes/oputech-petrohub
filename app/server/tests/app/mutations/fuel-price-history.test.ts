import { INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { hash } from 'argon2'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import request from 'supertest'
import { configureApplication } from '../../../src/configure-application'
import { FuelSetupService } from '../../../src/modules/fuel-setup/fuel-setup.service'
import { FuelProductColor } from '../../../src/modules/fuel-setup/schemas/fuel-product.schema'
import { TenantService } from '../../../src/modules/tenants/tenant.service'
import { UserRole } from '../../../src/modules/users/schemas/user.schema'
import { UsersService } from '../../../src/modules/users/users.service'

type HistoryEntry = {
  id: string
  revision: number
  status: 'scheduled' | 'applied'
  unitPrice: string
  effectiveDate: string
  effectiveHour: number
  recordedByName: string
  updatedByName: string | null
}

type ProductState = {
  id: string
  revision: number
  unitPrice: string
  nextPriceChange: { unitPrice: string } | null
  priceHistory: HistoryEntry[]
}

describe('fuel price history', () => {
  let replicaSet: MongoMemoryReplSet
  let app: INestApplication
  let tenantId: string
  let firstShiftId: string
  let memberUserId: string
  let adminToken: string
  let memberToken: string
  let businessDate: string
  const productIds: Record<string, string> = {}

  beforeAll(async () => {
    replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
    process.env.NODE_ENV = 'test'
    process.env.MONGODB_URI = replicaSet.getUri('petromate-price-history-test')
    process.env.CLIENT_ORIGIN = 'http://localhost:5173'
    process.env.AUTH_ACCESS_TOKEN_SECRET = 'test-access-secret-at-least-32-characters'
    process.env.AUTH_REFRESH_TOKEN_SECRET = 'test-refresh-secret-at-least-32-characters'
    process.env.SUPERADMIN_SCRIPT_SECRET = 'test-superadmin-secret-at-least-32-characters'
    process.env.LOG_LEVEL = 'silent'

    const { AppModule } = await import('../../../src/app.module')
    app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] })
    configureApplication(app)
    await app.init()

    const users = app.get(UsersService)
    const tenants = app.get(TenantService)
    const setup = app.get(FuelSetupService)
    const owner = await users.create({ username: 'history-owner', passwordHash: await hash('OwnerPassword123'), role: UserRole.SUPERADMIN })
    const tenant = await tenants.create(owner._id, { name: 'History Station' })
    tenantId = tenant._id.toHexString()
    await users.create({ username: 'history-admin', passwordHash: await hash('AdminPassword123'), role: UserRole.ADMIN, accountHolderId: owner._id, tenantIds: [tenant._id] })
    const member = await users.create({ username: 'history-member', passwordHash: await hash('MemberPassword123'), role: UserRole.MEMBER, accountHolderId: owner._id, tenantIds: [tenant._id] })
    memberUserId = member._id.toHexString()
    const first = await tenants.createShift(tenant._id, { name: 'Morning', startTime: '05:00', endTime: '13:00' })
    firstShiftId = first.id.toHexString()
    await tenants.createShift(tenant._id, { name: 'Afternoon', startTime: '13:00', endTime: '21:00' })

    // One product per scenario so price plans never overlap between tests.
    const colors = [FuelProductColor.GREEN, FuelProductColor.ORANGE, FuelProductColor.RED, FuelProductColor.YELLOW]
    for (const [index, name] of ['SCHEDULED', 'APPLIED', 'REPORTS', 'AUDIT'].entries()) {
      const product = await setup.createProduct(tenant._id, { name, color: colors[index]!, unitPrice: '10.00' })
      productIds[name] = product._id.toHexString()
      await setup.createMeter(tenant._id, { label: `${name} 1`, productId: product._id, initialReading: '100.000' })
    }

    adminToken = await login('history-admin', 'AdminPassword123')
    memberToken = await login('history-member', 'MemberPassword123')
    const context = await graphql(memberToken, `query { reportCreationContext { businessDate } }`)
    businessDate = context.body.data.reportCreationContext.businessDate as string
  }, 60_000)

  afterAll(async () => {
    await app?.close()
    await replicaSet?.stop()
  })

  it('lists, edits and deletes scheduled price changes with concurrency and permission checks', async () => {
    const productId = productIds.SCHEDULED!
    const nearDate = offsetDate(businessDate, 2)
    const farDate = offsetDate(businessDate, 3)
    await schedule(productId, '15.00', nearDate, 9)
    await schedule(productId, '16.00', farDate, 9)

    const listed = await product(productId)
    expect(listed.priceHistory.map((entry) => [entry.unitPrice, entry.effectiveDate, entry.status])).toEqual([
      ['16', farDate, 'scheduled'],
      ['15', nearDate, 'scheduled'],
    ])
    expect(listed.priceHistory[0]).toMatchObject({ revision: 0, recordedByName: 'history-admin', updatedByName: null })
    expect(listed.nextPriceChange).toMatchObject({ unitPrice: '15' })

    const near = listed.priceHistory[1]!
    const base = { productId, priceChangeId: near.id, expectedPriceChangeRevision: near.revision, expectedProductRevision: listed.revision }

    const denied = await updateChange(memberToken, { ...base, unitPrice: '11.00', effectiveDate: nearDate, effectiveHour: 9 })
    expect(errorCode(denied)).toBe('FORBIDDEN')

    const edited = await updateChange(adminToken, { ...base, unitPrice: '15.50', effectiveDate: nearDate, effectiveHour: 10 })
    expect(edited.body.errors).toBeUndefined()
    expect(edited.body.data.updateFuelPriceChange.revision).toBe(listed.revision + 1)
    const afterEdit = await product(productId)
    expect(afterEdit.nextPriceChange).toMatchObject({ unitPrice: '15.5' })
    expect(afterEdit.priceHistory.find((entry) => entry.id === near.id)).toMatchObject({
      unitPrice: '15.5',
      effectiveHour: 10,
      revision: 1,
      updatedByName: 'history-admin',
    })

    // Stale entry revision and stale product revision are both rejected.
    const staleEntry = await updateChange(adminToken, { ...base, expectedProductRevision: afterEdit.revision, unitPrice: '17.00', effectiveDate: nearDate, effectiveHour: 10 })
    expect(errorCode(staleEntry)).toBe('CONFLICT')
    const staleProduct = await updateChange(adminToken, { ...base, expectedPriceChangeRevision: 1, unitPrice: '17.00', effectiveDate: nearDate, effectiveHour: 10 })
    expect(errorCode(staleProduct)).toBe('CONFLICT')

    // Moving an entry to a past business date is still blocked.
    const backdated = await updateChange(adminToken, {
      ...base,
      expectedPriceChangeRevision: 1,
      expectedProductRevision: afterEdit.revision,
      unitPrice: '15.50',
      effectiveDate: offsetDate(businessDate, -1),
      effectiveHour: 9,
    })
    expect(errorCode(backdated)).toBe('INVALID_INPUT')

    const staleDelete = await deleteChange(adminToken, { productId, priceChangeId: near.id, expectedPriceChangeRevision: 0, expectedProductRevision: afterEdit.revision })
    expect(errorCode(staleDelete)).toBe('CONFLICT')
    const deniedDelete = await deleteChange(memberToken, { productId, priceChangeId: near.id, expectedPriceChangeRevision: 1, expectedProductRevision: afterEdit.revision })
    expect(errorCode(deniedDelete)).toBe('FORBIDDEN')

    const deleted = await deleteChange(adminToken, { productId, priceChangeId: near.id, expectedPriceChangeRevision: 1, expectedProductRevision: afterEdit.revision })
    expect(deleted.body.errors).toBeUndefined()
    const afterDelete = await product(productId)
    expect(afterDelete.priceHistory.map((entry) => entry.unitPrice)).toEqual(['16'])
    expect(afterDelete.nextPriceChange).toMatchObject({ unitPrice: '16' })
    expect(afterDelete.revision).toBe(afterEdit.revision + 1)
  })

  it('edits and deletes an applied past entry and re-derives the current price', async () => {
    const productId = productIds.APPLIED!
    // Hour 0 of today's business date is already in effect and precedes the first shift.
    await schedule(productId, '12.00', businessDate, 0)
    const applied = await product(productId)
    expect(applied.unitPrice).toBe('12')
    expect(applied.priceHistory[0]).toMatchObject({ status: 'applied', unitPrice: '12' })

    // Past entries stay editable as long as their effective time is not moved.
    const edited = await updateChange(adminToken, {
      productId,
      priceChangeId: applied.priceHistory[0]!.id,
      expectedPriceChangeRevision: 0,
      expectedProductRevision: applied.revision,
      unitPrice: '13.00',
      effectiveDate: businessDate,
      effectiveHour: 0,
    })
    expect(edited.body.errors).toBeUndefined()
    expect(edited.body.data.updateFuelPriceChange.unitPrice).toBe('13')

    const afterEdit = await product(productId)
    const deleted = await deleteChange(adminToken, {
      productId,
      priceChangeId: afterEdit.priceHistory[0]!.id,
      expectedPriceChangeRevision: 1,
      expectedProductRevision: afterEdit.revision,
    })
    expect(deleted.body.errors).toBeUndefined()
    expect(deleted.body.data.deleteFuelPriceChange.unitPrice).toBe('10')
    expect((await product(productId)).priceHistory).toEqual([])
  })

  it('protects submitted reports and marks overlapping drafts stale', async () => {
    const productId = productIds.REPORTS!
    await schedule(productId, '12.00', businessDate, 6)

    const oldPriceReport = await createReport(firstShiftId, '05:00')
    const saved = await saveReport(oldPriceReport)
    await submitReport(saved)
    const draft = await createReport(firstShiftId, '06:00')
    expect(draft.disposals.readings.find((reading: { productId: string }) => reading.productId === productId)).toMatchObject({ unitPrice: '12' })

    const current = await product(productId)
    const entry = current.priceHistory[0]!

    // A price-only edit leaves the 05:00-06:00 submitted report alone but invalidates the 06:00 draft.
    const edited = await updateChange(adminToken, {
      productId,
      priceChangeId: entry.id,
      expectedPriceChangeRevision: 0,
      expectedProductRevision: current.revision,
      unitPrice: '14.00',
      effectiveDate: businessDate,
      effectiveHour: 6,
    })
    expect(edited.body.errors).toBeUndefined()
    expect((await reportDetail(draft.id)).stale).toBe(true)

    // Deleting the boundary would merge the slot the submitted report was split from.
    const afterEdit = await product(productId)
    const blocked = await deleteChange(adminToken, {
      productId,
      priceChangeId: entry.id,
      expectedPriceChangeRevision: 1,
      expectedProductRevision: afterEdit.revision,
    })
    expect(errorCode(blocked)).toBe('CONFLICT')
    expect((await product(productId)).priceHistory).toHaveLength(1)

    // Moving the boundary away from the submitted report is blocked for the same reason.
    const moved = await updateChange(adminToken, {
      productId,
      priceChangeId: entry.id,
      expectedPriceChangeRevision: 1,
      expectedProductRevision: afterEdit.revision,
      unitPrice: '14.00',
      effectiveDate: businessDate,
      effectiveHour: 7,
    })
    expect(errorCode(moved)).toBe('CONFLICT')
  })

  it('exposes who recorded and who last edited an entry', async () => {
    const productId = productIds.AUDIT!
    await schedule(productId, '18.00', offsetDate(businessDate, 5), 8)
    const before = await product(productId)
    const entry = before.priceHistory[0]!
    expect(entry).toMatchObject({ recordedByName: 'history-admin', updatedByName: null })

    await updateChange(adminToken, {
      productId,
      priceChangeId: entry.id,
      expectedPriceChangeRevision: entry.revision,
      expectedProductRevision: before.revision,
      unitPrice: '19.00',
      effectiveDate: offsetDate(businessDate, 5),
      effectiveHour: 8,
    })
    expect((await product(productId)).priceHistory[0]).toMatchObject({ recordedByName: 'history-admin', updatedByName: 'history-admin', revision: 1 })
  })

  async function schedule(productId: string, unitPrice: string, effectiveDate: string, effectiveHour: number) {
    const current = await product(productId)
    const response = await graphql(adminToken, `mutation ($input: ChangeFuelPriceInput!) { changeFuelPrice(input: $input) { id } }`, {
      input: { productId, expectedRevision: current.revision, unitPrice, effectiveDate, effectiveHour },
    })
    expect(response.body.errors).toBeUndefined()
  }

  async function product(productId: string): Promise<ProductState> {
    const response = await graphql(adminToken, `query { fuelSetup { products {
      id revision unitPrice nextPriceChange { unitPrice }
      priceHistory { id revision status unitPrice effectiveDate effectiveHour recordedByName updatedByName }
    } } }`)
    expect(response.body.errors).toBeUndefined()
    return response.body.data.fuelSetup.products.find((item: { id: string }) => item.id === productId)
  }

  function updateChange(token: string, input: Record<string, unknown>) {
    return graphql(token, `mutation ($input: UpdateFuelPriceChangeInput!) { updateFuelPriceChange(input: $input) { id revision unitPrice } }`, { input })
  }

  function deleteChange(token: string, input: Record<string, unknown>) {
    return graphql(token, `mutation ($input: DeleteFuelPriceChangeInput!) { deleteFuelPriceChange(input: $input) { id revision unitPrice } }`, { input })
  }

  async function createReport(shiftId: string, startTime: string) {
    const context = await graphql(memberToken, `query { reportCreationContext { slots { id shift { id } interval { startTime } } } }`)
    expect(context.body.errors).toBeUndefined()
    const slot = context.body.data.reportCreationContext.slots.find((item: { shift: { id: string }; interval: { startTime: string } }) =>
      item.shift.id === shiftId && item.interval.startTime === startTime,
    )
    expect(slot).toBeDefined()
    const response = await graphql(memberToken, `mutation ($input: CreateReportInput!) { createReport(input: $input) { report { ${detailFields} } } }`, {
      input: { slotId: slot.id, businessDate, assigneeIds: [memberUserId] },
    })
    expect(response.body.errors).toBeUndefined()
    return response.body.data.createReport.report
  }

  async function saveReport(report: { id: string; revision: number; disposals: { revision: number; readings: Array<{ meterId: string; openingReading: string }> } }) {
    const response = await graphql(memberToken, `mutation ($input: SaveReportDraftInput!) { saveReportDraft(input: $input) { ${detailFields} } }`, {
      input: {
        reportId: report.id,
        expectedReportRevision: report.revision,
        expectedDisposalRevision: report.disposals.revision,
        incomeEntries: [],
        expenseEntries: [],
        lubricantSales: [],
        disposalReadings: report.disposals.readings.map((reading) => ({
          meterId: reading.meterId,
          closingReading: String(Number(reading.openingReading) + 10),
          calibration: '0.000',
        })),
      },
    })
    expect(response.body.errors).toBeUndefined()
    return response.body.data.saveReportDraft
  }

  async function submitReport(report: { id: string; revision: number; disposals: { revision: number } }) {
    const response = await graphql(memberToken, `mutation ($input: ReportTransitionInput!) { submitReport(input: $input) { id status } }`, {
      input: { reportId: report.id, expectedReportRevision: report.revision, expectedDisposalRevision: report.disposals.revision },
    })
    expect(response.body.errors).toBeUndefined()
  }

  async function reportDetail(reportId: string) {
    const response = await graphql(memberToken, `query ($input: ReportInput!) { report(input: $input) { ${detailFields} } }`, { input: { reportId } })
    expect(response.body.errors).toBeUndefined()
    return response.body.data.report
  }

  async function login(username: string, password: string): Promise<string> {
    const response = await request(app.getHttpServer()).post('/api/auth/session').set('origin', 'http://localhost:5173').send({ username, password }).expect(200)
    return response.body.accessToken as string
  }

  function graphql(token: string, query: string, variables?: Record<string, unknown>) {
    return request(app.getHttpServer()).post('/graphql').set('origin', 'http://localhost:5173').set('authorization', `Bearer ${token}`).set('x-tenant-id', tenantId).send({ query, variables })
  }
})

const detailFields = `
  id status stale revision
  disposals { revision readings { meterId productId unitPrice openingReading } }
`

function errorCode(response: { body: { errors?: Array<{ extensions?: { originalError?: { code?: string } } }> } }) {
  return response.body.errors?.[0]?.extensions?.originalError?.code
}

function offsetDate(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const result = new Date(Date.UTC(year, month - 1, day + days))
  return [result.getUTCFullYear(), result.getUTCMonth() + 1, result.getUTCDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0'))
    .join('-')
}
