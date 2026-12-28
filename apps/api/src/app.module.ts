import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { DatabaseModule } from './db/index.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ExportModule } from './export/export.module.js';
import { HealthController } from './health/health.controller.js';
import { AccountsModule } from './ledger/accounts/accounts.module.js';
import { BudgetsModule } from './ledger/budgets/budgets.module.js';
import { CategoriesModule } from './ledger/categories/categories.module.js';
import { DraftsModule } from './ledger/drafts/drafts.module.js';
import { RatesModule } from './ledger/rates/rates.module.js';
import { TagsModule } from './ledger/tags/tags.module.js';
import { TransactionsModule } from './ledger/transactions/transactions.module.js';
import { MetaModule } from './meta/meta.module.js';
import { PrivacyModule } from './privacy/privacy.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { UsageLimitsModule } from './usagelimits/usage-limits.module.js';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    MetaModule,
    UsageLimitsModule,
    AccountsModule,
    CategoriesModule,
    TagsModule,
    BudgetsModule,
    RatesModule,
    TransactionsModule,
    DraftsModule,
    SettingsModule,
    ReportsModule,
    DashboardModule,
    // M5 Lane B (data export + privacy contact form) registrations grouped together.
    ExportModule,
    PrivacyModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
