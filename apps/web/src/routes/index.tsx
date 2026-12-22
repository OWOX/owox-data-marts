import { Navigate, type RouteObject } from 'react-router';
import MainLayout from '../layouts/MainLayout';
import About from '../pages/About';
import NotFound from '../pages/NotFound';
import DataMartsPage from '../pages/data-marts/list/DataMartsPage.tsx';
import DataMartInsightsPage from '../pages/data-marts/insights/DataMartInsightsPage.tsx';
import DataMartReportsPage from '../pages/data-marts/reports/DataMartReportsPage.tsx';
import DataMartRunsPage from '../pages/data-marts/runs/DataMartRunsPage.tsx';
import DataMartSchedulesPage from '../pages/data-marts/schedules/DataMartSchedulesPage.tsx';
import ModelCanvasPage from '../pages/data-marts/model-canvas/ModelCanvasPage.tsx';
import { DataMartDetailsPage } from '../pages/data-marts/edit';
import CreateDataMartPage from '../pages/data-marts/create/CreateDataMartPage.tsx';
import { DataStorageListPage } from '../pages/data-storage';
import { ConnectorsListPage } from '../pages/connectors/ConnectorsListPage';
import { DataDestinationListPage } from '../pages/data-destination/DataDestinationListPage';
import { ProjectSettingsPage } from '../pages/project-settings/ProjectSettingsPage';
import { CheckoutResultPage, PricingPage } from '../pages/project-settings/PricingPages';
import { ProjectNotificationsPage } from '../pages/notifications/project';
import { RequestAccessPage } from '../pages/request-access/RequestAccessPage';
import { LegacyRequestAccessRedirect } from '../pages/request-access/LegacyRequestAccessRedirect';
import { dataMartDetailsRoutes } from './data-marts/routes';
import { projectSettingsRoutes } from './project-settings/routes';
import { ProjectRedirect } from '../components/ProjectRedirect';
import { oauthRoutes } from './oauth.routes';
import { RootErrorBoundary, LayoutErrorBoundary } from '../components/errors';
import { MyApiKeysPage } from '../features/api-keys/pages/MyApiKeysPage';
import { SearchPage } from '../pages/search/SearchPage';
import { ConnectFlowLayout } from '../layouts/ConnectFlowLayout';
import { ConnectGoogleSheetsPage } from '../pages/connect/ConnectGoogleSheetsPage';
import { ConnectGoogleSheetsDonePage } from '../pages/connect/ConnectGoogleSheetsDonePage';
import { ConnectCredentialSetupPage } from '../pages/connect/ConnectCredentialSetupPage';
import { pluginsRoutes } from './plugins/routes';
import { CredentialsPage } from '../pages/credentials/CredentialsPage';
import ConnectorBuilderRoutePage from '../pages/connectors/builder/BuilderPage';
import { InviteTeammatesPage } from '../pages/onboarding/InviteTeammatesPage';
import { QuickSetupRoute } from '../features/quick-setup';
import { MyAccountPage } from '../features/my-account/MyAccountPage';
import { AccountLinkPage } from '../features/my-account/AccountLinkPage';
import { accountLinkRoutes } from '../features/my-account/account-link-paths';
import {
  MY_ACCOUNT_EMAIL_PATH,
  MY_ACCOUNT_PATH,
  MY_ACCOUNT_PREFIX,
  MY_ACCOUNT_PROJECTS_PATH,
} from '../features/idp/utils/my-account-path';

const routes: RouteObject[] = [
  ...accountLinkRoutes.map(({ path, action }) => ({
    path,
    element: <AccountLinkPage action={action} />,
  })),
  {
    index: true,
    path: '/',
    element: <ProjectRedirect />,
    errorElement: <RootErrorBoundary />,
  },
  {
    path: '/ui/:projectId',
    element: <MainLayout />,
    errorElement: <RootErrorBoundary />,
    children: [
      {
        path: 'request-access',
        element: <RequestAccessPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'about',
        element: <About />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        index: true,
        element: <DataMartsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      ...pluginsRoutes,
      {
        path: 'data-marts',
        element: <DataMartsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-marts/create',
        element: <CreateDataMartPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-marts/runs',
        element: <DataMartRunsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-marts/schedules',
        element: <DataMartSchedulesPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-marts/reports',
        element: <DataMartReportsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-marts/insights',
        element: <DataMartInsightsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-marts/models',
        element: <ModelCanvasPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-marts/:id',
        element: <DataMartDetailsPage />,
        errorElement: <LayoutErrorBoundary />,
        children: dataMartDetailsRoutes,
      },
      {
        path: 'data-storages',
        element: <DataStorageListPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'connectors',
        element: <ConnectorsListPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'data-destinations',
        element: <DataDestinationListPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'credentials',
        element: <CredentialsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'search',
        element: <SearchPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'project-settings',
        element: <ProjectSettingsPage />,
        errorElement: <LayoutErrorBoundary />,
        children: projectSettingsRoutes,
      },
      {
        path: 'pricing',
        element: <PricingPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'checkout/success',
        element: <CheckoutResultPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      // Legacy redirects: old /members and /members/contexts bookmarks land on
      // the new Project Settings page. Kept as thin redirects for one release
      // cycle — remove once internal links are updated.
      {
        path: 'members',
        element: <Navigate to='../project-settings/members' replace />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'members/contexts',
        element: <Navigate to='../project-settings/contexts' replace />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'me/api-keys',
        element: <MyApiKeysPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'quick-setup',
        element: <QuickSetupRoute />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'notifications',
        element: <ProjectNotificationsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        // Also /connectors/builder/new: one route, so a new connector's first save keeps it.
        path: 'connectors/builder/:id',
        element: <ConnectorBuilderRoutePage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: '*',
        element: <NotFound />,
      },
    ],
  },
  {
    path: '/ui/:projectId/connect',
    element: <ConnectFlowLayout />,
    errorElement: <RootErrorBoundary />,
    children: [
      {
        path: 'credentials/:setupId',
        element: <ConnectCredentialSetupPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'google-sheets',
        element: <ConnectGoogleSheetsPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: 'google-sheets/done',
        element: <ConnectGoogleSheetsDonePage />,
        errorElement: <LayoutErrorBoundary />,
      },
    ],
  },
  {
    // First-run steps linked from the sign-up questionnaire: same guards, no app chrome.
    path: '/ui/:projectId/onboarding',
    element: <ConnectFlowLayout flow='onboarding' />,
    errorElement: <RootErrorBoundary />,
    children: [
      {
        path: 'invite-teammates',
        element: <InviteTeammatesPage />,
        errorElement: <LayoutErrorBoundary />,
      },
    ],
  },
  {
    ...oauthRoutes,
    errorElement: <RootErrorBoundary />,
  },
  {
    path: MY_ACCOUNT_PREFIX,
    element: <MainLayout accountOnly />,
    errorElement: <RootErrorBoundary />,
    children: [
      {
        index: true,
        element: <Navigate to={MY_ACCOUNT_PATH} replace />,
      },
      {
        path: MY_ACCOUNT_PATH,
        element: <MyAccountPage />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: MY_ACCOUNT_PROJECTS_PATH,
        element: <MyAccountPage section='projects' />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: MY_ACCOUNT_EMAIL_PATH,
        element: <MyAccountPage section='email-preferences' />,
        errorElement: <LayoutErrorBoundary />,
      },
      {
        path: '*',
        element: <Navigate to={MY_ACCOUNT_PATH} replace />,
      },
    ],
  },
  {
    path: '/request-access',
    element: <LegacyRequestAccessRedirect />,
    errorElement: <RootErrorBoundary />,
  },
  {
    path: '*',
    element: <NotFound />,
    errorElement: <RootErrorBoundary />,
  },
];

export default routes;
