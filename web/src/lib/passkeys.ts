import { request } from "./channel-api"

export async function passkey(action: "register" | "login") {
  if (
    !window.PublicKeyCredential ||
    !PublicKeyCredential.parseRequestOptionsFromJSON
  )
    throw Error("Use a recent browser with passkey support.")
  const path = "passkeys/" + action
  const credential =
    action === "register"
      ? await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
            await request<PublicKeyCredentialCreationOptionsJSON>(
              path + "/options",
              {}
            )
          )
        })
      : await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(
            await request<PublicKeyCredentialRequestOptionsJSON>(
              path + "/options",
              {}
            )
          )
        })
  if (!(credential instanceof PublicKeyCredential))
    throw Error("Passkey unavailable")
  await request(path + "/verify", credential.toJSON())
}
