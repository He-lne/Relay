import { api } from "./api";
import { fromB64url, toB64url } from "../../shared/crypto/bytes";

/** Browser side of WebAuthn. The Worker sends and expects base64url strings; the browser wants ArrayBuffers. */

export const passkeysSupported = () => typeof PublicKeyCredential !== "undefined" && !!navigator.credentials;

const b = (x: ArrayBuffer | null | undefined) => (x ? toB64url(new Uint8Array(x)) : "");

/** Asks the browser for a passkey signature; returns the body for /api/passkeys/login/verify. */
export async function getPasskeyAssertion(): Promise<Record<string, string>> {
  const o = await api.passkeys.loginOptions();
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: fromB64url(o.challenge),
      rpId: o.rpId,
      timeout: o.timeout,
      userVerification: "required",
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey was chosen.");
  const r = cred.response as AuthenticatorAssertionResponse;
  const body: Record<string, string> = {
    credentialId: b(cred.rawId),
    clientDataJSON: b(r.clientDataJSON),
    authenticatorData: b(r.authenticatorData),
    signature: b(r.signature),
  };
  if (r.userHandle && r.userHandle.byteLength) body.userHandle = b(r.userHandle);
  return body;
}

/** Creates a passkey for the signed-in user. `authKey` re-authenticates the request. */
export async function createPasskey(authKey: string, name: string) {
  const o = await api.passkeys.registerOptions(authKey);
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: fromB64url(o.challenge),
      rp: o.rp,
      user: { id: fromB64url(o.user.id), name: o.user.name, displayName: o.user.displayName },
      pubKeyCredParams: o.pubKeyCredParams,
      timeout: o.timeout,
      attestation: "none",
      authenticatorSelection: o.authenticatorSelection,
      excludeCredentials: o.excludeCredentials.map((c) => ({ type: c.type, id: fromB64url(c.id) })),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey was created.");
  const r = cred.response as AuthenticatorAttestationResponse;
  return api.passkeys.registerVerify({
    credentialId: b(cred.rawId),
    clientDataJSON: b(r.clientDataJSON),
    attestationObject: b(r.attestationObject),
    name,
  });
}
