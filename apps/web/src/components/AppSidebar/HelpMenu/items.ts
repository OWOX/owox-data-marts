import type { HelpMenuItem } from './types';
import {
  Info,
  Clapperboard,
  MessagesSquare,
  Rocket,
  Airplay,
  ListTodo,
  Sparkles,
} from 'lucide-react';
import { openIntercom } from '../../../app/intercom/intercomUtils';

export function helpMenuItems(
  openPopover: (id: string) => void,
  openSetupChecklist: () => void,
  openAiAssistant?: () => void
): HelpMenuItem[] {
  return [
    {
      type: 'menu-item',
      title: 'What´s new',
      icon: Rocket,
      href: 'https://www.owox.com/product/changelog?utm_source=community_edition&utm_medium=organic&utm_campaign=support_menu_dropdown&utm_content=whats_new',
      visible: true,
    },
    { type: 'separator' },
    {
      type: 'menu-item',
      title: 'Get to know OWOX',
      icon: ListTodo,
      onClick: () => {
        openSetupChecklist();
      },
      visible: true,
    },
    {
      type: 'menu-item',
      title: 'Documentation',
      href: 'https://www.owox.com/docs?utm_source=community_edition&utm_medium=organic&utm_campaign=support_menu_dropdown&utm_content=documentation',
      icon: Info,
      visible: { flagKey: 'MENU_DOCUMENTATION_COMMUNITY_EDITION_VISIBLE', expectedValue: 'true' },
    },
    {
      type: 'menu-item',
      title: 'Documentation',
      href: 'https://www.owox.com/docs?utm_source=app_owox_com&utm_medium=organic&utm_campaign=support_menu_dropdown&utm_content=documentation',
      icon: Info,
      visible: { flagKey: 'MENU_DOCUMENTATION_OWOX_CLOUD_VISIBLE', expectedValue: 'true' },
    },
    {
      type: 'submenu',
      title: 'Video tutorials',
      icon: Clapperboard,
      visible: true,
      submenu: {
        options: [
          {
            label: 'Getting Started with Data Marts',
            icon: Airplay,
            onClick: () => {
              openPopover('video-3-getting-started-with-data-marts');
            },
          },
          {
            label: 'SQL to Google Sheets in Minutes',
            icon: Airplay,
            onClick: () => {
              openPopover('video-1-google-sheets');
            },
          },
          {
            label: 'Data Studio Setup',
            icon: Airplay,
            onClick: () => {
              openPopover('video-2-looker');
            },
          },
          {
            label: 'Complete BigQuery storage setup to publish Data Marts',
            icon: Airplay,
            onClick: () => {
              openPopover('video-4-legacy-storage-setup');
            },
          },
          {
            label: 'Insights: how to get automated reports from questions',
            icon: Airplay,
            onClick: () => {
              openPopover('video-5-try-insights');
            },
          },
          {
            label: 'Email reports: how to send reports by email',
            icon: Airplay,
            onClick: () => {
              openPopover('video-6-email-reports');
            },
          },
        ],
      },
    },
    { type: 'separator' },
    {
      type: 'menu-item',
      title: 'Online Chat',
      icon: MessagesSquare,
      onClick: () => {
        openIntercom();
      },
      visible: true,
    },
    ...(openAiAssistant
      ? [
          {
            type: 'menu-item' as const,
            title: 'Let your AI do this',
            icon: Sparkles,
            onClick: openAiAssistant,
            visible: true,
          },
        ]
      : []),
  ];
}
