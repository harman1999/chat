/** Shared by the two halves of a SAML sign-in (start and the assertion consumer). */
export const SAML_COOKIE = "helix_saml";
export const SAML_STATE_TTL_SECONDS = 600;
export const samlStateKey = (relayState: string) => `saml:state:${relayState}`;
