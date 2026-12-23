# AI credential encryption on Render

The application encrypts administrator-approved AI provider credentials with
AES-256-GCM. Configure `AI_SECRETS_ENCRYPTION_KEY` in the Render web service's
Environment settings as a Base64-encoded, random 32-byte key. For example,
generate a key locally with `openssl rand -base64 32`, then enter it directly
in Render. Never commit it, place it in a `NEXT_PUBLIC_` variable, or include it
in logs or support messages.

Keep the key stable across restarts and deployments. Existing encrypted
credentials depend on the exact key that encrypted them. If it is missing or
invalid, restore the original value before using saved credentials. If the
original key is permanently lost, the stored credentials cannot be recovered;
an administrator must re-enter them after configuring a replacement key.
Do not rotate this key as a routine deployment step.
