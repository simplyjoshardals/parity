# Real signed fixtures (Spike 3F)

What Paystack and Flutterwave **really sent** to a test-mode webhook URL, kept byte for byte so the
signature checks (T8.1, T8.2) can be proved against bytes a provider signed. Made by `capture:serve`;
see `docs/SETUP.md`, "3F".

```
captures/<provider>-<time>-<n>.body   the request body, exactly as it arrived
captures/<provider>-<time>-<n>.meta   JSON: when it arrived, the headers, the body's size and SHA-256
secrets.json                          the test-mode signing secrets the captures were signed with
```

- **Never edit, reformat, rename or re-save a `.body` file.** One changed byte, including a line ending,
  breaks the signature. `.gitattributes` here stops git converting them. The tests compare each body with
  the SHA-256 in its `.meta` and say so if it changed.
- **Nothing is scrubbed**, because scrubbing breaks the signature. The captures hold the test customer's
  details (use a made-up email, never a real person) and test-mode ids. Only test mode is ever captured.
- **`secrets.json` is committed on purpose**, and only holds secrets that verify webhooks and nothing
  else: Paystack's `whsec_` signing secret(s) and the Flutterwave secret hash. **Rotate or revoke each one in
  its dashboard after capturing**, so the committed value is dead. Never put an API secret key (`sk_...`)
  here: the tests refuse a file that does. The deprecated `X-Paystack-Signature` header is signed with the
  secret key, so it is checked only when `SPIKE_3F_PAYSTACK_SECRET_KEY` is set in your own `.env`.
- Format of `secrets.json`:

```json
{
  "paystackSigningSecrets": ["whsec_..."],
  "flutterwaveSecretHashes": ["..."]
}
```
