/**
 * Passkeys in the browser, through the platform's own API (no library): the server
 * speaks the standard JSON form, and `PublicKeyCredential` converts it to and from
 * what the browser wants.
 */

/** The person closed the prompt, or it timed out. Not an error worth showing in red. */
export class PasskeyCancelled extends Error {
  constructor() {
    super("The passkey prompt was closed.");
    this.name = "PasskeyCancelled";
  }
}

export function passkeysSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function" &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function"
  );
}

function explain(error: unknown): never {
  if (error instanceof DOMException) {
    // Closing the prompt, a timeout and "no matching passkey" all arrive as this one error.
    if (error.name === "NotAllowedError" || error.name === "AbortError") throw new PasskeyCancelled();
    if (error.name === "InvalidStateError") throw new Error("This device already has a passkey for this account.");
    if (error.name === "SecurityError") throw new Error("Passkeys only work on the site's real address. Check you are using the right one.");
  }
  throw error;
}

/** Asks the device to make a passkey. Returns the JSON to send to the server. */
export async function createPasskey(options: PublicKeyCredentialCreationOptionsJSON): Promise<unknown> {
  try {
    const credential = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) });
    if (!credential) throw new PasskeyCancelled();
    return (credential as PublicKeyCredential).toJSON();
  } catch (error) {
    return explain(error);
  }
}

/** Whether the browser can offer passkeys in the sign-in field's autofill list (no button press needed). */
export async function conditionalPasskeysAvailable(): Promise<boolean> {
  try {
    return passkeysSupported() && (await PublicKeyCredential.isConditionalMediationAvailable?.()) === true;
  } catch {
    return false;
  }
}

/**
 * Waits quietly: the passkey shows up in the address field's autofill list, and this
 * resolves only if the person picks one. `signal` cancels it (they typed a password
 * instead, or the page changed).
 */
export async function getPasskeyFromAutofill(options: PublicKeyCredentialRequestOptionsJSON, signal: AbortSignal): Promise<unknown> {
  try {
    const credential = await navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
      mediation: "conditional",
      signal,
    });
    if (!credential) throw new PasskeyCancelled();
    return (credential as PublicKeyCredential).toJSON();
  } catch (error) {
    // This runs by itself when the page opens, so nobody asked for it: a browser or device that cannot do it
    // (Chrome without a platform authenticator says "Resident credentials ... are not supported") is not an
    // error to show, just a sign-in page without the autofill extra.
    if (error instanceof DOMException && error.name === "NotSupportedError") throw new PasskeyCancelled();
    return explain(error);
  }
}

/** Asks the device to sign a challenge with a passkey. Returns the JSON to send to the server. */
export async function getPasskey(options: PublicKeyCredentialRequestOptionsJSON): Promise<unknown> {
  try {
    const credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
    if (!credential) throw new PasskeyCancelled();
    return (credential as PublicKeyCredential).toJSON();
  } catch (error) {
    return explain(error);
  }
}
