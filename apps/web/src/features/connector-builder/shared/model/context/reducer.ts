import { setAtPath } from '../manifestPath';
import { createEmptyManifest, type BuilderManifest } from '../manifest.types';
import { BuilderActionType, type BuilderAction, type BuilderState } from './types';

export const initialBuilderState: BuilderState = {
  id: null,
  manifest: createEmptyManifest(),
  versions: [],
  activeVersionId: null,
  activeVersion: null,
  loadedVersion: null,
  logo: null,
  savedLogo: null,
  savedManifest: null,
  dirty: false,
  saving: false,
  publishing: false,
  error: null,
  sample: null,
  codeInvalid: false,
  manifestOrigin: 'form',
  manifestRevision: 0,
  testInputs: { values: {}, keysFrom: 'values', credentialId: null },
  credentialsRevision: 0,
};

export function builderReducer(state: BuilderState, action: BuilderAction): BuilderState {
  switch (action.type) {
    case BuilderActionType.SET_MANIFEST:
      return {
        ...state,
        manifest: action.payload,
        dirty: false,
        manifestRevision: state.manifestRevision + 1,
      };
    case BuilderActionType.SET_PATH:
      return {
        ...state,
        manifest: setAtPath<BuilderManifest>(
          state.manifest,
          action.payload.path,
          action.payload.value
        ),
        dirty: true,
      };
    case BuilderActionType.REMOVE_PARAMETER: {
      const params = Object.fromEntries(
        Object.entries(state.manifest.parameters).filter(([k]) => k !== action.payload)
      );
      return { ...state, manifest: { ...state.manifest, parameters: params }, dirty: true };
    }
    case BuilderActionType.REMOVE_NODE: {
      const nodes = Object.fromEntries(
        Object.entries(state.manifest.nodes).filter(([k]) => k !== action.payload)
      );
      return { ...state, manifest: { ...state.manifest, nodes }, dirty: true };
    }
    case BuilderActionType.SET_META:
      return {
        ...state,
        id: action.payload.id,
        versions: action.payload.versions,
        activeVersionId: action.payload.activeVersionId,
        activeVersion: action.payload.activeVersion,
        loadedVersion: action.payload.loadedVersion,
      };
    case BuilderActionType.SET_DIRTY:
      return { ...state, dirty: action.payload };
    // Clean only while the builder still holds what was saved: an edit made while the save
    // was in flight is in the state but not on the server.
    case BuilderActionType.MARK_SAVED: {
      const clean = state.manifest === action.payload && state.logo === state.savedLogo;
      return { ...state, savedManifest: action.payload, dirty: state.dirty && !clean };
    }
    case BuilderActionType.SET_LOGO:
      return { ...state, logo: action.payload, dirty: true };
    case BuilderActionType.MARK_LOADED:
      return {
        ...state,
        logo: action.payload,
        savedLogo: action.payload,
        savedManifest: state.manifest,
      };
    case BuilderActionType.MARK_LOGO_SAVED:
      return { ...state, savedLogo: action.payload };
    case BuilderActionType.SET_SAVING:
      return { ...state, saving: action.payload };
    case BuilderActionType.SET_PUBLISHING:
      return { ...state, publishing: action.payload };
    case BuilderActionType.SET_ERROR:
      return { ...state, error: action.payload };
    case BuilderActionType.SET_SAMPLE:
      return { ...state, sample: action.payload };
    case BuilderActionType.SET_TEST_INPUTS:
      return { ...state, testInputs: { ...state.testInputs, ...action.payload } };
    case BuilderActionType.CREDENTIAL_CREATED:
      return { ...state, credentialsRevision: state.credentialsRevision + 1 };
    // Returning the same object on a no-op is what lets Code mode report validity on every
    // keystroke: React bails out of the render entirely when the reducer returns `state`.
    case BuilderActionType.SET_CODE_INVALID:
      return state.codeInvalid === action.payload
        ? state
        : { ...state, codeInvalid: action.payload };
    case BuilderActionType.SET_MANIFEST_ORIGIN: {
      // An import outranks Code mode, which outranks the form; 'form' is the reset.
      const next =
        action.payload === 'code' && state.manifestOrigin !== 'form'
          ? state.manifestOrigin
          : action.payload;
      return next === state.manifestOrigin ? state : { ...state, manifestOrigin: next };
    }
    default:
      return state;
  }
}
