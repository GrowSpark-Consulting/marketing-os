export {
  createVercelDomains,
  VERCEL_DOMAIN_TAKEN_MESSAGE,
  type DomainConfig,
  type ProjectDomain,
  type VercelConfig,
  type VercelDomains,
  type VerificationChallenge,
  type VerifyResult,
} from './client.js';
export {
  createDomainChecks,
  rewriteHostFor,
  type DomainChecks,
  type OriginResult,
  type ProbeResult,
} from './checks.js';
export { createVercelDomainsFromEnv, vercelConfigFromEnv } from './from-env.js';
export {
  checkDomainState,
  onVercel,
  recordName,
  vercelMissing,
  wwwOf,
  type DomainState,
  type DomainStateDependencies,
  type DomainToCheck,
} from './state.js';
