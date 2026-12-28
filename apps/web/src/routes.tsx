// Single route table for the seven daily-use areas. Phase-2 screen lanes replace the
// placeholder files in src/screens/<area>/index.tsx; paths and nav labels stay stable here.
import type { AppRoute } from './lib/router';
import AccountsScreen from './screens/accounts';
import BudgetsScreen from './screens/budgets';
import CategoriesScreen from './screens/categories';
import DraftsScreen from './screens/drafts';
import EntryScreen from './screens/entry';
import HistoryScreen from './screens/history';
import RatesScreen from './screens/rates';
import SettingsScreen from './screens/settings';
import TagsScreen from './screens/tags';

export interface AppRouteDefinition extends AppRoute {
  readonly label: string;
}

export const APP_ROUTES: readonly AppRouteDefinition[] = [
  { path: '/accounts', label: 'Accounts', component: AccountsScreen },
  { path: '/categories', label: 'Categories', component: CategoriesScreen },
  { path: '/tags', label: 'Tags', component: TagsScreen },
  { path: '/entry', label: 'New entry', component: EntryScreen },
  { path: '/drafts', label: 'Drafts', component: DraftsScreen },
  { path: '/history', label: 'History', component: HistoryScreen },
  { path: '/budgets', label: 'Budgets', component: BudgetsScreen },
  { path: '/rates', label: 'Rates', component: RatesScreen },
  { path: '/settings', label: 'Settings', component: SettingsScreen },
];

export const DEFAULT_ROUTE_PATH = '/entry';
