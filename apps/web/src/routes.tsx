// Single route table for the daily-use areas plus the settings sub-routes. Routes marked
// showInNav: false (settings sub-screens) render in the router but stay out of the primary nav.
import type { AppRoute } from './lib/router';
import AccountsScreen from './screens/accounts';
import BudgetsScreen from './screens/budgets';
import CategoriesScreen from './screens/categories';
import DashboardScreen from './screens/dashboard';
import DraftsScreen from './screens/drafts';
import EntryScreen from './screens/entry';
import HistoryScreen from './screens/history';
import RatesScreen from './screens/rates';
import ReportsScreen from './screens/reports';
import SettingsScreen from './screens/settings';
import SecurityScreen from './screens/settings/security';
import TagsScreen from './screens/tags';

export interface AppRouteDefinition extends AppRoute {
  readonly label: string;
  readonly showInNav?: boolean;
}

export const APP_ROUTES: readonly AppRouteDefinition[] = [
  { path: '/dashboard', label: 'Dashboard', component: DashboardScreen },
  { path: '/accounts', label: 'Accounts', component: AccountsScreen },
  { path: '/categories', label: 'Categories', component: CategoriesScreen },
  { path: '/tags', label: 'Tags', component: TagsScreen },
  { path: '/entry', label: 'New entry', component: EntryScreen },
  { path: '/drafts', label: 'Drafts', component: DraftsScreen },
  { path: '/history', label: 'History', component: HistoryScreen },
  { path: '/budgets', label: 'Budgets', component: BudgetsScreen },
  { path: '/rates', label: 'Rates', component: RatesScreen },
  { path: '/reports', label: 'Reports', component: ReportsScreen },
  { path: '/settings', label: 'Settings', component: SettingsScreen },
  { path: '/settings/security', label: 'Security', component: SecurityScreen, showInNav: false },
];

export const NAV_ROUTES: readonly AppRouteDefinition[] = APP_ROUTES.filter(
  (route) => route.showInNav !== false,
);

export const DEFAULT_ROUTE_PATH = '/dashboard';
