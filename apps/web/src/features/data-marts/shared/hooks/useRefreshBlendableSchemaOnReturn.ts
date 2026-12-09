import { useRefreshOnReturn } from '../../../../shared/hooks/useRefreshOnReturn';
import { useInvalidateBlendableSchema } from './useInvalidateBlendableSchema';

/** Refetches the blendable schema when the person returns after using a link that opens another tab. */
export function useRefreshBlendableSchemaOnReturn(): () => void {
  return useRefreshOnReturn(useInvalidateBlendableSchema());
}
