import { INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { hash } from 'argon2'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import request from 'supertest'
import Decimal from 'decimal.js'
import { configureApplication } from '../../../src/configure-application'
import { FuelSetupService } from '../../../src/modules/fuel-setup/fuel-setup.service'
import { FuelProductColor } from '../../../src/modules/fuel-setup/schemas/fuel-product.schema'
import { InventoryService } from '../../../src/modules/inventory/inventory.service'
import { TenantService } from '../../../src/modules/tenants/tenant.service'
import { UserRole } from '../../../src/modules/users/schemas/user.schema'
import { UsersService } from '../../../src/modules/users/users.service'

describe('report disposal lifecycle', () => {
  let replicaSet: MongoMemoryReplSet
  let app: INestApplication
  let tenantId: string
  let firstShiftId: string
  let secondShiftId: string
  let fuelProductId: string
  let unusedFuelProductId: string
  let snapshottedReportId: string
  let lubricantProductId: string
  let memberUserId: string

  beforeAll(async () => {
    replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
    process.env.NODE_ENV = 'test'
    process.env.MONGODB_URI = replicaSet.getUri('petromate-reports-test')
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
    const inventory = app.get(InventoryService)
    const owner = await users.create({ username: 'report-owner', passwordHash: await hash('OwnerPassword123'), role: UserRole.SUPERADMIN })
    const tenant = await tenants.create(owner._id, { name: 'Report Station' })
    tenantId = tenant._id.toHexString()
    await users.create({ username: 'report-admin', passwordHash: await hash('AdminPassword123'), role: UserRole.ADMIN, accountHolderId: owner._id, tenantIds: [tenant._id] })
    const member = await users.create({ username: 'report-member', passwordHash: await hash('MemberPassword123'), role: UserRole.MEMBER, accountHolderId: owner._id, tenantIds: [tenant._id] })
    memberUserId = member._id.toHexString()
    await users.create({ username: 'report-other-member', passwordHash: await hash('OtherMemberPassword123'), role: UserRole.MEMBER, accountHolderId: owner._id, tenantIds: [tenant._id] })
    const first = await tenants.createShift(tenant._id, { name: 'Morning', startTime: '05:00', endTime: '13:00' })
    const second = await tenants.createShift(tenant._id, { name: 'Afternoon', startTime: '13:00', endTime: '21:00' })
    firstShiftId = first.id.toHexString()
    secondShiftId = second.id.toHexString()
    const product = await setup.createProduct(tenant._id, { name: 'ADO', color: FuelProductColor.GREEN, unitPrice: '10.00' })
    fuelProductId = product._id.toHexString()
    await setup.createMeter(tenant._id, { label: 'ADO 1', productId: product._id, initialReading: '100.000' })
    const unusedProduct = await setup.createProduct(tenant._id, { name: 'XTR', color: FuelProductColor.ORANGE, unitPrice: '12.00' })
    unusedFuelProductId = unusedProduct._id.toHexString()
    const lubricant = await inventory.createProduct(
      tenant._id,
      { userId: owner._id, name: owner.username },
      { name: 'Engine Oil 1L', unit: 'bottle', unitPrice: '125.00', openingStock: '1', idempotencyKey: 'test-opening-engine-oil' },
    )
    lubricantProductId = lubricant._id.toHexString()
  }, 60_000)

  afterAll(async () => {
    await app?.close()
    await replicaSet?.stop()
  })

  it('blocks predecessor deletion, then rolls the latest submitted reading back for normal recreation', async () => {
    const memberToken = await login('report-member', 'MemberPassword123')
    const otherMemberToken = await login('report-other-member', 'OtherMemberPassword123')
    const adminToken = await login('report-admin', 'AdminPassword123')
    const superadminToken = await login('report-owner', 'OwnerPassword123')
    const context = await graphql(memberToken, `query { reportCreationContext { businessDate } }`)
    const businessDate = context.body.data.reportCreationContext.businessDate as string

    const memberFinancialSummary = await financialSummary(memberToken, businessDate, businessDate)
    expect(memberFinancialSummary.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })

    let first = await createReport(memberToken, firstShiftId, businessDate)
    expect(first.remarks).toBe('')
    const initialRevision = first.revision
    const creatorRemarks = await updateRemarks(memberToken, first, '  Opening shift reviewed.  ')
    expect(creatorRemarks.body.errors).toBeUndefined()
    first = creatorRemarks.body.data.updateReportRemarks
    expect(first.remarks).toBe('Opening shift reviewed.')

    const staleRemarks = await updateRemarks(adminToken, { ...first, revision: initialRevision }, 'Stale update')
    expect(staleRemarks.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'CONFLICT' })
    const otherMemberRemarks = await updateRemarks(otherMemberToken, first, 'Unauthorized update')
    expect(otherMemberRemarks.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })
    const oversizedRemarks = await updateRemarks(memberToken, first, 'x'.repeat(1001))
    expect(oversizedRemarks.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })
    const reportsInRange = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { items { id businessDate } totalCount } }`, {
      input: { startDate: businessDate, endDate: businessDate, offset: 0, limit: 20 },
    })
    expect(reportsInRange.body.errors).toBeUndefined()
    expect(reportsInRange.body.data.reports).toEqual({
      items: [{ id: first.id, businessDate }],
      totalCount: 1,
    })

    const submittedDraftsExcluded = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { items { id } totalCount } }`, {
      input: { startDate: businessDate, endDate: businessDate, submittedOnly: true, offset: 0 },
    })
    expect(submittedDraftsExcluded.body.errors).toBeUndefined()
    expect(submittedDraftsExcluded.body.data.reports).toEqual({ items: [], totalCount: 0 })

    const reportsOutsideRange = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { items { id } totalCount } }`, {
      input: { startDate: '1900-01-01', endDate: '1900-01-31', offset: 0, limit: 20 },
    })
    expect(reportsOutsideRange.body.errors).toBeUndefined()
    expect(reportsOutsideRange.body.data.reports).toEqual({ items: [], totalCount: 0 })

    const incompleteRange = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { totalCount } }`, {
      input: { startDate: businessDate, offset: 0, limit: 20 },
    })
    expect(incompleteRange.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })

    const reversedRange = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { totalCount } }`, {
      input: { startDate: '2026-02-01', endDate: '2026-01-01', offset: 0, limit: 20 },
    })
    expect(reversedRange.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })

    const firstSaved = await saveReport(memberToken, first.id, first.revision, first.disposals.revision, '110.000')
    let firstSubmitted = await transition(memberToken, 'submitReport', firstSaved.id, firstSaved.revision, firstSaved.disposals.revision)
    expect(firstSubmitted.totals).toMatchObject({ cashFuelSales: '1100', pumpSales: '80', overShort: '1020' })
    expect(firstSubmitted.totals.lubricantSales).toBe('375')

    const creatorSubmittedRemarks = await updateRemarks(memberToken, firstSubmitted, 'Creator post-submission update')
    expect(creatorSubmittedRemarks.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })
    const clearedRemarks = await updateRemarks(adminToken, firstSubmitted, '')
    expect(clearedRemarks.body.errors).toBeUndefined()
    firstSubmitted = clearedRemarks.body.data.updateReportRemarks
    expect(firstSubmitted.remarks).toBe('')
    const administratorRemarks = await updateRemarks(superadminToken, firstSubmitted, 'Reviewed after submission.')
    expect(administratorRemarks.body.errors).toBeUndefined()
    firstSubmitted = administratorRemarks.body.data.updateReportRemarks
    expect(firstSubmitted.remarks).toBe('Reviewed after submission.')

    const submittedFinancialSummary = await financialSummary(adminToken, businessDate, businessDate)
    expect(submittedFinancialSummary.body.errors).toBeUndefined()
    expect(submittedFinancialSummary.body.data.financialSummary).toEqual({
      startDate: businessDate,
      endDate: businessDate,
      bucketInterval: 'day',
      includedReportCount: 1,
      totals: { income: '1000', expenses: '100', lubricantSales: '375' },
      disposalTotals: [
        { productId: fuelProductId, productName: 'ADO', productColor: 'green', netVolume: '8' },
        { productId: unusedFuelProductId, productName: 'XTR', productColor: 'orange', netVolume: '0' },
      ],
      buckets: [{
        startDate: businessDate,
        endDate: businessDate,
        amounts: { income: '1000', expenses: '100', lubricantSales: '375' },
      }],
    })

    const paddedFinancialSummary = await financialSummary(
      adminToken,
      offsetDate(businessDate, -1),
      offsetDate(businessDate, 1),
    )
    expect(paddedFinancialSummary.body.errors).toBeUndefined()
    expect(paddedFinancialSummary.body.data.financialSummary).toMatchObject({
      bucketInterval: 'day',
      totals: { income: '1000', expenses: '100', lubricantSales: '375' },
      buckets: [
        { amounts: { income: '0', expenses: '0', lubricantSales: '0' } },
        { amounts: { income: '1000', expenses: '100', lubricantSales: '375' } },
        { amounts: { income: '0', expenses: '0', lubricantSales: '0' } },
      ],
    })

    const weeklyBuckets = await financialSummary(adminToken, offsetDate(businessDate, -31), businessDate)
    expect(weeklyBuckets.body.errors).toBeUndefined()
    expect(weeklyBuckets.body.data.financialSummary).toMatchObject({
      bucketInterval: 'week',
      includedReportCount: 1,
      totals: { income: '1000', expenses: '100', lubricantSales: '375' },
    })

    const submittedReports = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { items { id effective status totals { cashFuelSales pumpSales overShort lubricantSales } disposals { readings { productId productName productColor netVolume } } } totalCount } }`, {
      input: { startDate: businessDate, endDate: businessDate, submittedOnly: true, offset: 0 },
    })
    expect(submittedReports.body.errors).toBeUndefined()
    expect(submittedReports.body.data.reports).toEqual({
      items: [{
        id: first.id,
        effective: true,
        status: 'submitted',
        totals: { cashFuelSales: '1100', pumpSales: '80', overShort: '1020', lubricantSales: '375' },
        disposals: {
          readings: [{ productId: fuelProductId, productName: 'ADO', productColor: 'green', netVolume: '8' }],
        },
      }],
      totalCount: 1,
    })
    expect((await inventoryProducts(memberToken)).items.find((item: { id: string }) => item.id === lubricantProductId)).toMatchObject({ id: lubricantProductId, stockCount: '-2' })

    const second = await createReport(memberToken, secondShiftId, businessDate)
    expect(second.disposals.readings[0].openingReading).toBe('110')

    const blocked = await deleteReport(adminToken, firstSubmitted, 'Incorrect first report')
    expect(blocked.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'CONFLICT' })

    const forbidden = await deleteReport(otherMemberToken, second, 'Remove another user report')
    expect(forbidden.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })

    const secondDeleted = await deleteReport(memberToken, second, 'Remove dependent draft')
    expect(secondDeleted.body.errors).toBeUndefined()
    expect(secondDeleted.body.data.deleteReport.status).toBe('revoked')

    const latestFirst = await reportDetail(adminToken, firstSubmitted.id)
    const firstDeleted = await deleteReport(adminToken, latestFirst, 'Incorrect submitted readings')
    expect(firstDeleted.body.errors).toBeUndefined()
    expect(firstDeleted.body.data.deleteReport).toMatchObject({ status: 'revoked', effective: false, revokedFromStatus: 'submitted' })
    const listByStatuses = (statuses?: string[]) => graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { items { id status } totalCount } }`, {
      input: { startDate: businessDate, endDate: businessDate, ...(statuses ? { statuses } : {}) },
    })
    const activeOnly = await listByStatuses(['draft', 'submitted'])
    expect(activeOnly.body.errors).toBeUndefined()
    expect(activeOnly.body.data.reports).toEqual({ items: [], totalCount: 0 })
    const revokedOnly = await listByStatuses(['revoked'])
    expect(revokedOnly.body.errors).toBeUndefined()
    expect(revokedOnly.body.data.reports.totalCount).toBe(2)
    expect(revokedOnly.body.data.reports.items.map((item: { status: string }) => item.status)).toEqual(['revoked', 'revoked'])
    const unfiltered = await listByStatuses()
    expect(unfiltered.body.data.reports.totalCount).toBe(2)
    const invalidStatus = await listByStatuses(['archived'])
    expect(invalidStatus.body.errors).toBeDefined()
    const revokedRemarks = await updateRemarks(adminToken, firstDeleted.body.data.deleteReport, 'Cannot annotate revoked report')
    expect(revokedRemarks.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'CONFLICT' })
    const revokedFinancialSummary = await financialSummary(adminToken, businessDate, businessDate)
    expect(revokedFinancialSummary.body.errors).toBeUndefined()
    expect(revokedFinancialSummary.body.data.financialSummary).toMatchObject({
      includedReportCount: 0,
      totals: { income: '0', expenses: '0', lubricantSales: '0' },
      disposalTotals: [
        { productId: fuelProductId, productName: 'ADO', productColor: 'green', netVolume: '0' },
        { productId: unusedFuelProductId, productName: 'XTR', productColor: 'orange', netVolume: '0' },
      ],
      buckets: [{ amounts: { income: '0', expenses: '0', lubricantSales: '0' } }],
    })
    expect((await inventoryProducts(memberToken)).items.find((item: { id: string }) => item.id === lubricantProductId)?.stockCount).toBe('1')
    const stockHistory = await graphql(memberToken, `query ($input: StockMovementsInput!) { stockMovements(input: $input) { items { type quantityChange balanceBefore balanceAfter } pageInfo { endCursor hasNextPage } } }`, { input: { productId: lubricantProductId, first: 2 } })
    expect(stockHistory.body.errors).toBeUndefined()
    expect(stockHistory.body.data.stockMovements.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'report_sale', quantityChange: '-3', balanceAfter: '-2' }),
      expect.objectContaining({ type: 'report_reversal', quantityChange: '3', balanceAfter: '1' }),
    ]))
    expect(stockHistory.body.data.stockMovements.pageInfo).toMatchObject({ endCursor: expect.any(String), hasNextPage: true })
    const olderStockHistory = await graphql(memberToken, `query ($input: StockMovementsInput!) { stockMovements(input: $input) { items { type quantityChange balanceBefore balanceAfter } pageInfo { endCursor hasNextPage } } }`, {
      input: { productId: lubricantProductId, first: 2, after: stockHistory.body.data.stockMovements.pageInfo.endCursor },
    })
    expect(olderStockHistory.body.errors).toBeUndefined()
    expect(olderStockHistory.body.data.stockMovements.items).toEqual([
      expect.objectContaining({ type: 'opening', quantityChange: '1', balanceBefore: '0', balanceAfter: '1' }),
    ])
    expect(olderStockHistory.body.data.stockMovements.pageInfo.hasNextPage).toBe(false)
    const invalidStockHistoryCursor = await graphql(memberToken, `query ($input: StockMovementsInput!) { stockMovements(input: $input) { items { type } } }`, {
      input: { productId: lubricantProductId, first: 2, after: 'not-a-cursor' },
    })
    expect(invalidStockHistoryCursor.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })

    const negativeManual = await graphql(adminToken, `mutation ($input: RecordStockMovementInput!) { recordStockMovement(input: $input) { type quantityChange balanceAfter } }`, { input: { productId: lubricantProductId, type: 'stock_out', quantity: '5', reason: 'Damaged stock correction', idempotencyKey: 'test-manual-negative-stock' } })
    expect(negativeManual.body.errors).toBeUndefined()
    expect(negativeManual.body.data.recordStockMovement).toEqual({ type: 'stock_out', quantityChange: '-5', balanceAfter: '-4' })
    const forbiddenMovement = await graphql(memberToken, `mutation ($input: RecordStockMovementInput!) { recordStockMovement(input: $input) { id } }`, { input: { productId: lubricantProductId, type: 'stock_in', quantity: '1', reason: 'Unauthorized change', idempotencyKey: 'test-forbidden-stock-change' } })
    expect(forbiddenMovement.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })

    const productInput = { name: 'Transmission Fluid', unit: 'bottle', unitPrice: '95.00', openingStock: '-3', idempotencyKey: 'test-negative-opening-stock' }
    const createdProduct = await graphql(adminToken, `mutation ($input: CreateInventoryProductInput!) { createInventoryProduct(input: $input) { id name stockCount unitPrice unit } }`, { input: productInput })
    expect(createdProduct.body.errors).toBeUndefined()
    expect(createdProduct.body.data.createInventoryProduct).toMatchObject({ name: 'Transmission Fluid', stockCount: '-3', unitPrice: '95', unit: 'bottle' })
    const retriedProduct = await graphql(adminToken, `mutation ($input: CreateInventoryProductInput!) { createInventoryProduct(input: $input) { id } }`, { input: productInput })
    expect(retriedProduct.body.errors).toBeUndefined()
    expect(retriedProduct.body.data.createInventoryProduct.id).toBe(createdProduct.body.data.createInventoryProduct.id)

    const memberConfiguration = await graphql(memberToken, `query { recurringIncomeConfiguration { revision } }`)
    expect(memberConfiguration.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })

    const configuration = await graphql(adminToken, `query { recurringIncomeConfiguration { revision fields { id description active } } }`)
    expect(configuration.body.errors).toBeUndefined()
    const configured = await graphql(adminToken, `mutation ($input: UpdateRecurringIncomeConfigurationInput!) { updateRecurringIncomeConfiguration(input: $input) { revision fields { id description active } } }`, {
      input: {
        expectedRevision: configuration.body.data.recurringIncomeConfiguration.revision,
        fields: [{ id: null, description: 'PayMaya', active: true }],
      },
    })
    expect(configured.body.errors).toBeUndefined()

    const recreated = await createReport(memberToken, firstShiftId, businessDate)
    expect(recreated.id).not.toBe(first.id)
    expect(recreated.disposals.readings[0]).toMatchObject({ openingReading: '100', openingSource: 'baseline' })
    expect(recreated.incomeEntries).toEqual([
      expect.objectContaining({
        recurringIncomeFieldId: configured.body.data.updateRecurringIncomeConfiguration.fields[0].id,
        description: 'PayMaya',
        amount: '0',
      }),
    ])

    const recurringEntry = recreated.incomeEntries[0]
    const recurringSaved = await graphql(memberToken, `mutation ($input: SaveReportDraftInput!) { saveReportDraft(input: $input) { ${detailFields} } }`, {
      input: {
        reportId: recreated.id,
        expectedReportRevision: recreated.revision,
        expectedDisposalRevision: recreated.disposals.revision,
        incomeEntries: [{ id: recurringEntry.id, description: recurringEntry.description, notes: null, amount: '0.00' }],
        expenseEntries: [],
        disposalReadings: [{ meterId: recreated.disposals.readings[0].meterId, closingReading: '101.000', calibration: '0.000' }],
      },
    })
    expect(recurringSaved.body.errors).toBeUndefined()
    expect(recurringSaved.body.data.saveReportDraft.incomeEntries[0]).toMatchObject({ amount: '0', recurringIncomeFieldId: recurringEntry.recurringIncomeFieldId })

    const protectedRemoval = await graphql(memberToken, `mutation ($input: SaveReportDraftInput!) { saveReportDraft(input: $input) { id } }`, {
      input: {
        reportId: recreated.id,
        expectedReportRevision: recurringSaved.body.data.saveReportDraft.revision,
        expectedDisposalRevision: recurringSaved.body.data.saveReportDraft.disposals.revision,
        incomeEntries: [],
        expenseEntries: [],
        disposalReadings: [{ meterId: recreated.disposals.readings[0].meterId, closingReading: '101.000', calibration: '0.000' }],
      },
    })
    expect(protectedRemoval.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })

    const archived = await graphql(adminToken, `mutation ($input: UpdateRecurringIncomeConfigurationInput!) { updateRecurringIncomeConfiguration(input: $input) { fields { id active } } }`, {
      input: {
        expectedRevision: configured.body.data.updateRecurringIncomeConfiguration.revision,
        fields: [{ id: recurringEntry.recurringIncomeFieldId, description: recurringEntry.description, active: false }],
      },
    })
    expect(archived.body.errors).toBeUndefined()
    expect(archived.body.data.updateRecurringIncomeConfiguration.fields[0]).toMatchObject({ id: recurringEntry.recurringIncomeFieldId, active: false })
    expect((await reportDetail(memberToken, recreated.id)).incomeEntries[0]).toMatchObject({ recurringIncomeFieldId: recurringEntry.recurringIncomeFieldId, description: 'PayMaya' })

    const superadminDeleted = await deleteReport(superadminToken, recurringSaved.body.data.saveReportDraft, 'Superadmin correction')
    expect(superadminDeleted.body.errors).toBeUndefined()
    expect(superadminDeleted.body.data.deleteReport.status).toBe('revoked')
  })

  it('splits a scheduled shift and cancels future hour-effective fuel price changes', async () => {
    const memberToken = await login('report-member', 'MemberPassword123')
    const adminToken = await login('report-admin', 'AdminPassword123')
    const context = await graphql(memberToken, `query { reportCreationContext { businessDate } }`)
    const businessDate = context.body.data.reportCreationContext.businessDate as string

    const changed = await graphql(adminToken, `mutation ($input: ChangeFuelPriceInput!) { changeFuelPrice(input: $input) { id unitPrice revision } }`, {
      input: {
        productId: fuelProductId,
        expectedRevision: 0,
        unitPrice: '12.00',
        effectiveDate: businessDate,
        effectiveHour: 6,
      },
    })
    expect(changed.body.errors).toBeUndefined()

    const splitContext = await graphql(memberToken, `query { reportCreationContext { slots { id shift { id } interval { startTime endTime } } } }`)
    expect(splitContext.body.errors).toBeUndefined()
    expect(splitContext.body.data.reportCreationContext.slots.map((slot: { shift: { id: string }; interval: { startTime: string; endTime: string } }) => ({
      shiftId: slot.shift.id,
      ...slot.interval,
    }))).toEqual([
      { shiftId: firstShiftId, startTime: '05:00', endTime: '06:00' },
      { shiftId: firstShiftId, startTime: '06:00', endTime: '13:00' },
      { shiftId: secondShiftId, startTime: '13:00', endTime: '21:00' },
    ])

    const oldPriceReport = await createReport(memberToken, firstShiftId, businessDate, '05:00')
    expect(oldPriceReport.disposals.readings[0].unitPrice).toBe('10')
    const saved = await saveReport(memberToken, oldPriceReport.id, oldPriceReport.revision, oldPriceReport.disposals.revision, '110.000')
    await transition(memberToken, 'submitReport', saved.id, saved.revision, saved.disposals.revision)

    const newPriceReport = await createReport(memberToken, firstShiftId, businessDate, '06:00')
    expect(newPriceReport.disposals.readings[0]).toMatchObject({ unitPrice: '12', openingReading: '110' })

    const corrected = await graphql(adminToken, `mutation ($input: ChangeFuelPriceInput!) { changeFuelPrice(input: $input) { unitPrice revision } }`, {
      input: {
        productId: fuelProductId,
        expectedRevision: 1,
        unitPrice: '14.00',
        effectiveDate: businessDate,
        effectiveHour: 6,
      },
    })
    expect(corrected.body.errors).toBeUndefined()
    const stale = await reportDetail(memberToken, newPriceReport.id)
    expect(stale.stale).toBe(true)

    const staleSubmission = await graphql(memberToken, `mutation ($input: ReportTransitionInput!) { submitReport(input: $input) { id } }`, {
      input: {
        reportId: stale.id,
        expectedReportRevision: stale.revision,
        expectedDisposalRevision: stale.disposals.revision,
      },
    })
    expect(staleSubmission.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'CONFLICT' })

    const correctedContext = await graphql(memberToken, `query { reportCreationContext { slots { interval { startTime endTime } } } }`)
    expect(correctedContext.body.data.reportCreationContext.slots.map((slot: { interval: { startTime: string; endTime: string } }) => slot.interval)).toEqual([
      { startTime: '05:00', endTime: '06:00' },
      { startTime: '06:00', endTime: '13:00' },
      { startTime: '13:00', endTime: '21:00' },
    ])

    const blockedHistoricalChange = await graphql(adminToken, `mutation ($input: ChangeFuelPriceInput!) { changeFuelPrice(input: $input) { id } }`, {
      input: {
        productId: fuelProductId,
        expectedRevision: 2,
        unitPrice: '9.00',
        effectiveDate: businessDate,
        effectiveHour: 5,
      },
    })
    expect(blockedHistoricalChange.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'CONFLICT' })

    const deleted = await deleteReport(memberToken, stale, 'Recreate with corrected fuel price')
    expect(deleted.body.errors).toBeUndefined()
    const recreated = await createReport(memberToken, firstShiftId, businessDate, '06:00')
    expect(recreated.disposals.readings[0].unitPrice).toBe('14')
    snapshottedReportId = recreated.id

    const nextDate = new Date(`${businessDate}T00:00:00.000Z`)
    nextDate.setUTCDate(nextDate.getUTCDate() + 1)
    const futureDate = nextDate.toISOString().slice(0, 10)
    const scheduled = await graphql(adminToken, `mutation ($input: ChangeFuelPriceInput!) { changeFuelPrice(input: $input) { unitPrice revision } }`, {
      input: {
        productId: fuelProductId,
        expectedRevision: 2,
        unitPrice: '15.00',
        effectiveDate: futureDate,
        effectiveHour: 9,
      },
    })
    expect(scheduled.body.errors).toBeUndefined()
    const rescheduled = await graphql(adminToken, `mutation ($input: ChangeFuelPriceInput!) { changeFuelPrice(input: $input) { revision } }`, {
      input: {
        productId: fuelProductId,
        expectedRevision: scheduled.body.data.changeFuelPrice.revision,
        unitPrice: '16.00',
        effectiveDate: futureDate,
        effectiveHour: 9,
      },
    })
    expect(rescheduled.body.errors).toBeUndefined()

    const fuelSetup = await graphql(adminToken, `query { fuelSetup { products { id unitPrice nextPriceChange { unitPrice effectiveDate effectiveHour effectiveAt } } } }`)
    expect(fuelSetup.body.errors).toBeUndefined()
    expect(fuelSetup.body.data.fuelSetup.products.find((product: { id: string }) => product.id === fuelProductId)).toMatchObject({
      unitPrice: '14',
      nextPriceChange: { unitPrice: '16', effectiveDate: futureDate, effectiveHour: 9 },
    })
    const scheduledEffectiveAt = fuelSetup.body.data.fuelSetup.products.find((product: { id: string }) => product.id === fuelProductId).nextPriceChange.effectiveAt
    expect(Number.isNaN(Date.parse(scheduledEffectiveAt))).toBe(false)

    const deniedCancellation = await graphql(memberToken, `mutation ($input: CancelFuelPriceChangeInput!) { cancelFuelPriceChange(input: $input) { id } }`, {
      input: {
        productId: fuelProductId,
        expectedRevision: rescheduled.body.data.changeFuelPrice.revision,
        effectiveAt: scheduledEffectiveAt,
      },
    })
    expect(deniedCancellation.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })

    const cancelled = await graphql(adminToken, `mutation ($input: CancelFuelPriceChangeInput!) {
      cancelFuelPriceChange(input: $input) { unitPrice revision nextPriceChange { unitPrice } }
    }`, {
      input: {
        productId: fuelProductId,
        expectedRevision: rescheduled.body.data.changeFuelPrice.revision,
        effectiveAt: scheduledEffectiveAt,
      },
    })
    expect(cancelled.body.errors).toBeUndefined()
    expect(cancelled.body.data.cancelFuelPriceChange).toMatchObject({
      unitPrice: '14',
      revision: rescheduled.body.data.changeFuelPrice.revision + 1,
      nextPriceChange: null,
    })

    const afterCancellation = await graphql(adminToken, `query { fuelSetup { products { id unitPrice nextPriceChange { unitPrice } } } }`)
    expect(afterCancellation.body.data.fuelSetup.products.find((product: { id: string }) => product.id === fuelProductId)).toMatchObject({
      unitPrice: '14',
      nextPriceChange: null,
    })
  })

  it('requires unique normalized shift names and preserves report name snapshots', async () => {
    const adminToken = await login('report-admin', 'AdminPassword123')
    const renamed = await graphql(adminToken, `mutation ($input: UpdateShiftInput!) { updateShift(input: $input) { id name } }`, {
      input: { shiftId: firstShiftId, name: '  Daybreak   ', startTime: '05:00', endTime: '13:00' },
    })
    expect(renamed.body.errors).toBeUndefined()
    expect(renamed.body.data.updateShift.name).toBe('Daybreak')

    const duplicate = await graphql(adminToken, `mutation ($input: UpdateShiftInput!) { updateShift(input: $input) { id } }`, {
      input: { shiftId: secondShiftId, name: 'daybreak', startTime: '13:00', endTime: '21:00' },
    })
    expect(duplicate.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })

    const memberToken = await login('report-member', 'MemberPassword123')
    const setup = await graphql(adminToken, `query { fuelSetup { products { id name color revision } } }`)
    const product = setup.body.data.fuelSetup.products.find((item: { id: string }) => item.id === fuelProductId)
    const recolored = await graphql(adminToken, `mutation ($input: UpdateFuelProductInput!) {
      updateFuelProduct(input: $input) { id color revision }
    }`, { input: { productId: product.id, expectedRevision: product.revision, name: product.name, color: 'red' } })
    expect(recolored.body.errors).toBeUndefined()
    expect(recolored.body.data.updateFuelProduct.color).toBe('red')

    const historical = await reportDetail(memberToken, snapshottedReportId)
    expect(historical.shiftName).toBe('Morning')
    expect(historical.disposals.readings[0].productColor).toBe('green')
  })

  it('backfills past dates only when the report would be the latest in time', async () => {
    const memberToken = await login('report-member', 'MemberPassword123')
    const adminToken = await login('report-admin', 'AdminPassword123')
    const today = (await graphql(adminToken, `query { reportCreationContext { businessDate } }`)).body.data.reportCreationContext.businessDate as string
    const yesterday = offsetDate(today, -1)
    const laterReportsExist = 'Later reports exist. Revoke them first to backfill this period.'

    const memberPast = await creationContext(memberToken, yesterday)
    expect(memberPast.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })
    const future = await creationContext(adminToken, offsetDate(today, 1))
    expect(future.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })

    const blockedContext = await creationContext(adminToken, yesterday)
    expect(blockedContext.body.errors).toBeUndefined()
    expect(blockedContext.body.data.reportCreationContext.businessDate).toBe(yesterday)
    const blockedSlots = blockedContext.body.data.reportCreationContext.slots
    expect(blockedSlots).toHaveLength(2)
    expect(blockedSlots).toEqual(blockedSlots.map(() => expect.objectContaining({ canCreate: false, blockedReason: laterReportsExist })))
    const blockedCreate = await createReportOn(adminToken, yesterday, blockedSlots[0].id)
    expect(blockedCreate.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'INVALID_INPUT' })

    const todays = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { items { id effective interval { startAt } } } }`, {
      input: { startDate: today, endDate: today, offset: 0, limit: 20 },
    })
    expect(todays.body.errors).toBeUndefined()
    const effectiveToday = (todays.body.data.reports.items as Array<{ id: string; effective: boolean; interval: { startAt: string } }>)
      .filter((report) => report.effective)
      .sort((left, right) => right.interval.startAt.localeCompare(left.interval.startAt))
    expect(effectiveToday.length).toBeGreaterThan(0)
    for (const report of effectiveToday) {
      const revoked = await deleteReport(adminToken, await reportDetail(adminToken, report.id), 'Backfill earlier day')
      expect(revoked.body.errors).toBeUndefined()
    }

    const openContext = await creationContext(adminToken, yesterday)
    expect(openContext.body.errors).toBeUndefined()
    const [morning, afternoon] = openContext.body.data.reportCreationContext.slots
    expect(morning).toMatchObject({ canCreate: true, blockedReason: null })
    expect(afternoon).toMatchObject({ canCreate: false, blockedReason: 'Submit the previous report period first.' })

    const memberCreate = await createReportOn(memberToken, yesterday, morning.id)
    expect(memberCreate.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })

    const created = await createReportOn(adminToken, yesterday, morning.id)
    expect(created.body.errors).toBeUndefined()
    expect(created.body.data.createReport).toMatchObject({ created: true, report: { businessDate: yesterday } })
    const backfilled = created.body.data.createReport.report
    expect(backfilled.disposals.readings[0]).toMatchObject({ openingReading: '100', openingSource: 'baseline' })

    const reopened = await createReportOn(adminToken, yesterday, morning.id)
    expect(reopened.body.errors).toBeUndefined()
    expect(reopened.body.data.createReport).toMatchObject({ created: false, report: { id: backfilled.id } })

    const saved = await saveReport(adminToken, backfilled.id, backfilled.revision, backfilled.disposals.revision, '105.000')
    await transition(adminToken, 'submitReport', saved.id, saved.revision, saved.disposals.revision)

    const next = await createReportOn(adminToken, yesterday, afternoon.id)
    expect(next.body.errors).toBeUndefined()
    const nextReport = next.body.data.createReport.report
    expect(nextReport.disposals.readings[0]).toMatchObject({ openingReading: '105', openingSource: 'previous_report' })

    const revokedNext = await deleteReport(adminToken, nextReport, 'Recreate backfilled period')
    expect(revokedNext.body.errors).toBeUndefined()
    const recreated = await createReportOn(adminToken, yesterday, afternoon.id)
    expect(recreated.body.errors).toBeUndefined()
    expect(recreated.body.data.createReport.created).toBe(true)
    expect(recreated.body.data.createReport.report.id).not.toBe(nextReport.id)
    expect(recreated.body.data.createReport.report.disposals.readings[0]).toMatchObject({ openingReading: '105' })

    const todayContext = await graphql(memberToken, `query { reportCreationContext { businessDate slots { canCreate blockedReason } } }`)
    expect(todayContext.body.errors).toBeUndefined()
    expect(todayContext.body.data.reportCreationContext.businessDate).toBe(today)
    expect(todayContext.body.data.reportCreationContext.slots.every((slot: { blockedReason: string | null }) => slot.blockedReason !== laterReportsExist)).toBe(true)
  })

  it('lets administrators edit submitted reports, locking pump readings while newer reports depend on them', async () => {
    const memberToken = await login('report-member', 'MemberPassword123')
    const adminToken = await login('report-admin', 'AdminPassword123')
    const today = (await graphql(adminToken, `query { reportCreationContext { businessDate } }`)).body.data.reportCreationContext.businessDate as string
    const yesterday = offsetDate(today, -1)
    const listed = await graphql(adminToken, `query ($input: ReportsInput!) { reports(input: $input) { items { id status effective interval { startAt } } } }`, {
      input: { startDate: yesterday, endDate: yesterday, offset: 0, limit: 20 },
    })
    expect(listed.body.errors).toBeUndefined()
    const effective = (listed.body.data.reports.items as Array<{ id: string; status: string; effective: boolean; interval: { startAt: string } }>)
      .filter((report) => report.effective)
      .sort((left, right) => left.interval.startAt.localeCompare(right.interval.startAt))
    expect(effective.map((report) => report.status)).toEqual(['submitted', 'draft'])
    const [morningSummary, afternoonSummary] = effective as [typeof effective[number], typeof effective[number]]
    let morning = await reportDetail(adminToken, morningSummary.id)
    expect(morning.disposals.successorBatchId).toBeTruthy()
    const stockBefore = await lubricantStock(adminToken)

    const memberEdit = await updateSubmitted(memberToken, morning, {})
    expect(memberEdit.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'FORBIDDEN' })

    const lockedReadings = await updateSubmitted(adminToken, morning, {
      disposalReadings: [{ meterId: morning.disposals.readings[0].meterId, closingReading: '107.000', calibration: '2.000' }],
    })
    expect(lockedReadings.body.errors?.[0]?.message).toBe('Newer reports depend on these readings. Revoke them first to edit pump readings.')

    const edited = await updateSubmitted(adminToken, morning, {
      incomeEntries: [{ id: 'income-1', description: 'Cash received', notes: null, amount: '1200.00' }],
      lubricantSales: [{ id: 'lube-1', productId: lubricantProductId, quantity: '5' }],
      remarks: 'Corrected after audit.',
    })
    expect(edited.body.errors).toBeUndefined()
    morning = edited.body.data.updateSubmittedReport
    expect(morning).toMatchObject({
      status: 'submitted',
      remarks: 'Corrected after audit.',
      lastEditedByName: 'report-admin',
      totals: { cashFuelSales: '1300', pumpSales: '30', overShort: '1270', lubricantSales: '625' },
    })
    expect(morning.lastEditedAt).toEqual(expect.any(String))
    expect(await lubricantStock(adminToken)).toBe(new Decimal(stockBefore).minus(2).toFixed())

    const staleEdit = await updateSubmitted(adminToken, { ...morning, revision: morning.revision - 1 }, {})
    expect(staleEdit.body.errors?.[0]?.extensions?.originalError).toMatchObject({ code: 'CONFLICT' })

    const afternoon = await reportDetail(adminToken, afternoonSummary.id)
    expect((await deleteReport(adminToken, afternoon, 'Unlock earlier readings')).body.errors).toBeUndefined()
    morning = await reportDetail(adminToken, morning.id)
    expect(morning.disposals.successorBatchId).toBeNull()

    const readingsEdited = await updateSubmitted(adminToken, morning, {
      disposalReadings: [{ meterId: morning.disposals.readings[0].meterId, closingReading: '107.000', calibration: '2.000' }],
    })
    expect(readingsEdited.body.errors).toBeUndefined()
    morning = readingsEdited.body.data.updateSubmittedReport
    expect(morning.totals).toMatchObject({ pumpSales: '50', overShort: '1250' })
    expect(morning.disposals.readings[0]).toMatchObject({ closingReading: '107', sales: '50' })

    const context = await creationContext(adminToken, yesterday)
    const afternoonSlot = context.body.data.reportCreationContext.slots[1]
    const recreated = await createReportOn(adminToken, yesterday, afternoonSlot.id)
    expect(recreated.body.errors).toBeUndefined()
    expect(recreated.body.data.createReport.report.disposals.readings[0]).toMatchObject({ openingReading: '107', openingSource: 'previous_report' })

    expect((await deleteReport(adminToken, recreated.body.data.createReport.report, 'Clean up')).body.errors).toBeUndefined()
    expect((await deleteReport(adminToken, await reportDetail(adminToken, morning.id), 'Clean up')).body.errors).toBeUndefined()
    expect(await lubricantStock(adminToken)).toBe(new Decimal(stockBefore).plus(3).toFixed())
  })

  async function lubricantStock(token: string): Promise<string> {
    return (await inventoryProducts(token)).items.find((item: { id: string }) => item.id === lubricantProductId).stockCount
  }

  async function updateSubmitted(
    token: string,
    report: { id: string; revision: number; remarks: string; disposals: { revision: number }; incomeEntries: Array<{ id: string; description: string; notes: string | null; amount: string }>; lubricantSales: Array<{ id: string; productId: string; quantity: string }> },
    overrides: Record<string, unknown>,
  ) {
    return graphql(token, `mutation ($input: UpdateSubmittedReportInput!) { updateSubmittedReport(input: $input) { lastEditedAt lastEditedByName ${detailFields} } }`, {
      input: {
        reportId: report.id,
        expectedReportRevision: report.revision,
        expectedDisposalRevision: report.disposals.revision,
        incomeEntries: report.incomeEntries.map(({ id, description, notes, amount }) => ({ id, description, notes, amount })),
        expenseEntries: [{ id: 'expense-1', description: 'Cash expense', notes: null, amount: '100.00' }],
        lubricantSales: report.lubricantSales.map(({ id, productId, quantity }) => ({ id, productId, quantity })),
        remarks: report.remarks,
        ...overrides,
      },
    })
  }

  async function creationContext(token: string, businessDate: string) {
    return graphql(token, `query ($input: ReportCreationContextInput) {
      reportCreationContext(input: $input) { businessDate slots { id canCreate blockedReason interval { startTime } } }
    }`, { input: { businessDate } })
  }

  async function createReportOn(token: string, businessDate: string, slotId: string) {
    return graphql(token, `mutation ($input: CreateReportInput!) { createReport(input: $input) { created report { businessDate ${detailFields} } } }`, {
      input: { slotId, businessDate, assigneeIds: [memberUserId] },
    })
  }

  async function login(username: string, password: string): Promise<string> {
    const response = await request(app.getHttpServer()).post('/api/auth/session').set('origin', 'http://localhost:5173').send({ username, password }).expect(200)
    return response.body.accessToken as string
  }

  async function graphql(token: string, query: string, variables?: Record<string, unknown>) {
    return request(app.getHttpServer()).post('/graphql').set('origin', 'http://localhost:5173').set('authorization', `Bearer ${token}`).set('x-tenant-id', tenantId).send({ query, variables })
  }

  async function financialSummary(token: string, startDate: string, endDate: string) {
    return graphql(token, `query ($input: FinancialSummaryInput!) {
      financialSummary(input: $input) {
        startDate endDate bucketInterval includedReportCount
        totals { income expenses lubricantSales }
        buckets { startDate endDate amounts { income expenses lubricantSales } }
        disposalTotals { productId productName productColor netVolume }
      }
    }`, { input: { startDate, endDate } })
  }

  async function createReport(token: string, shiftId: string, businessDate: string, startTime?: string) {
    const context = await graphql(token, `query { reportCreationContext { slots { id shift { id } interval { startTime } report { id } } } }`)
    expect(context.body.errors).toBeUndefined()
    const slot = context.body.data.reportCreationContext.slots.find((item: { shift: { id: string }; interval: { startTime: string }; report?: { id: string } }) =>
      item.shift.id === shiftId && (!startTime || item.interval.startTime === startTime),
    )
    expect(slot).toBeDefined()
    const response = await graphql(token, `mutation ($input: CreateReportInput!) { createReport(input: $input) { report { ${detailFields} } } }`, { input: { slotId: slot.id, businessDate, assigneeIds: [memberUserId] } })
    expect(response.body.errors).toBeUndefined()
    return response.body.data.createReport.report
  }

  async function saveReport(token: string, reportId: string, expectedReportRevision: number, expectedDisposalRevision: number, closingReading: string) {
    const response = await graphql(token, `mutation ($input: SaveReportDraftInput!) { saveReportDraft(input: $input) { ${detailFields} } }`, {
      input: {
        reportId,
        expectedReportRevision,
        expectedDisposalRevision,
        incomeEntries: [{ id: 'income-1', description: 'Cash received', notes: null, amount: '1000.00' }],
        expenseEntries: [{ id: 'expense-1', description: 'Cash expense', notes: null, amount: '100.00' }],
        lubricantSales: [{ id: 'lube-1', productId: lubricantProductId, quantity: '3' }],
        disposalReadings: [{ meterId: (await reportDetail(token, reportId)).disposals.readings[0].meterId, closingReading, calibration: '2.000' }],
      },
    })
    expect(response.body.errors).toBeUndefined()
    return response.body.data.saveReportDraft
  }

  async function inventoryProducts(token: string) {
    const response = await graphql(token, `query ($input: InventoryProductsInput!) { inventoryProducts(input: $input) { items { id stockCount } } }`, { input: { search: '', activeOnly: false, offset: 0, limit: 20 } })
    expect(response.body.errors).toBeUndefined()
    return response.body.data.inventoryProducts
  }

  async function reportDetail(token: string, reportId: string) {
    const response = await graphql(token, `query ($input: ReportInput!) { report(input: $input) { ${detailFields} } }`, { input: { reportId } })
    expect(response.body.errors).toBeUndefined()
    return response.body.data.report
  }

  async function transition(token: string, field: 'submitReport', reportId: string, expectedReportRevision: number, expectedDisposalRevision: number) {
    const response = await graphql(token, `mutation ($input: ReportTransitionInput!) { ${field}(input: $input) { ${detailFields} } }`, { input: { reportId, expectedReportRevision, expectedDisposalRevision } })
    expect(response.body.errors).toBeUndefined()
    return response.body.data[field]
  }

  async function deleteReport(token: string, report: { id: string; revision: number; disposals: { revision: number } }, reason: string) {
    return graphql(token, `mutation ($input: DeleteReportInput!) { deleteReport(input: $input) { ${detailFields} } }`, { input: { reportId: report.id, expectedReportRevision: report.revision, expectedDisposalRevision: report.disposals.revision, reason } })
  }

  async function updateRemarks(token: string, report: { id: string; revision: number }, remarks: string) {
    return graphql(token, `mutation ($input: UpdateReportRemarksInput!) { updateReportRemarks(input: $input) { ${detailFields} } }`, {
      input: { reportId: report.id, expectedRevision: report.revision, remarks },
    })
  }
})

const detailFields = `
  id shiftName status effective stale revision revokedFromStatus remarks
  incomeEntries { id recurringIncomeFieldId description notes amount }
  lubricantSales { id productId productName unit quantity unitPrice amount }
  totals { cashFuelSales pumpSales overShort lubricantSales }
  disposals {
    revision status successorBatchId
    readings { meterId productId productName productColor unitPrice openingReading openingSource closingReading calibration netVolume sales }
  }
`

function offsetDate(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const result = new Date(Date.UTC(year, month - 1, day + days))
  return [result.getUTCFullYear(), result.getUTCMonth() + 1, result.getUTCDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0'))
    .join('-')
}
