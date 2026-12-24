import { type RefObject, useContext, useEffect, useRef } from 'react';
import { useAuth, useRole } from '../idp';
import { CollapsibleCardContext } from '../../shared/components/CollapsibleCard/CollapsibleCardContext';
import { type McpPromoEventContext, trackMcpPromoShown } from './analytics';
import {
  CHATGPT_CUSTOM_CONNECTOR_URL,
  CHATGPT_PLUGIN_URL,
  CLAUDE_CUSTOM_CONNECTOR_URL,
  CLAUDE_DIRECTORY_URL,
  MCP_CUSTOM_CONNECTOR_GUIDE_URL,
  MCP_DEPLOYMENT_GUIDE_URL,
  MCP_SETUP_GUIDE_URL,
} from './constants';

/** Claude and ChatGPT connect to a custom connector from their own cloud, over HTTPS only. */
export function needsPublicHttps(
  user: { mcpServerUrl?: string; mcpCustomConnector?: boolean } | null
): boolean {
  return !!user?.mcpCustomConnector && !user.mcpServerUrl?.startsWith('https://');
}

export function useIsMcpPromoAvailable(): boolean {
  const user = useAuth().user;
  return !!user?.mcpServerUrl && !needsPublicHttps(user);
}

/** The MCP URL of a self-managed deployment, which users add to their assistant as a custom connector. */
export function useCustomConnectorUrl(): string | null {
  const user = useAuth().user;
  return user?.mcpCustomConnector && user.mcpServerUrl ? user.mcpServerUrl : null;
}

const GUIDE_LABEL = 'How to set up the MCP connection';

/** Claude and ChatGPT links: their connector directories, or their custom connector settings. */
export function useConnectorLinks() {
  const customUrl = useCustomConnectorUrl();
  const needsHttps = needsPublicHttps(useAuth().user);
  return customUrl
    ? {
        customUrl,
        needsHttps,
        claudeUrl: CLAUDE_CUSTOM_CONNECTOR_URL,
        chatGptUrl: CHATGPT_CUSTOM_CONNECTOR_URL,
        guideUrl: needsHttps ? MCP_DEPLOYMENT_GUIDE_URL : MCP_CUSTOM_CONNECTOR_GUIDE_URL,
        guideLabel: needsHttps ? 'How to set it up' : GUIDE_LABEL,
      }
    : {
        customUrl,
        needsHttps: false,
        claudeUrl: CLAUDE_DIRECTORY_URL,
        chatGptUrl: CHATGPT_PLUGIN_URL,
        guideUrl: MCP_SETUP_GUIDE_URL,
        guideLabel: GUIDE_LABEL,
      };
}

/** Product rule: setup blocks show only to admins and editors, not to Business Users. */
export function useIsMcpSetupPromoAvailable(): boolean {
  const { canEdit } = useRole();
  return useIsMcpPromoAvailable() && canEdit;
}

export function useMcpPromoShown(
  ctx: McpPromoEventContext,
  visible: boolean,
  sentRef?: RefObject<boolean>
): void {
  const ownSent = useRef(false);
  const sent = sentRef ?? ownSent;
  useEffect(() => {
    if (!visible || sent.current) return;
    sent.current = true;
    trackMcpPromoShown(ctx);
  }, [visible, ctx, sent]);
}

export function useMcpPromoShownWhenExpanded(
  ctx: McpPromoEventContext,
  enabled = true,
  sentRef?: RefObject<boolean>
): void {
  const { isCollapsed } = useContext(CollapsibleCardContext);
  useMcpPromoShown(ctx, enabled && !isCollapsed, sentRef);
}
