# Waitlist consent and deletion

## Consent record

Version `demo-waitlist-checkbox-v3` uses an unchecked, required checkbox with this wording:

> I agree that Immersive may store my email and email me a demo invitation. This does not subscribe me to other marketing.

The adjacent notice reads:

> Joining creates a waitlist entry, not an account. You can withdraw consent and request deletion of your waitlist entry and associated personal data.

The server requires the current client consent version and records normalized email, registration time and this version. Older cached forms are rejected with a refresh prompt, so their automatic consent flag is not relabelled as v3. These records do not prove email ownership. Preserve this version's wording when changing the form. Existing `demo-waitlist-submit-v2` rows retain their original version; they must not be relabelled as checkbox consent or treated as permission for general marketing. Duplicate submissions preserve the original record.

## Owner procedure for withdrawal and deletion

This is a manual procedure, not an automated deletion feature. The waitlist creates no login account. Do not imply that removing a waitlist entry deletes a future product account, its projects or its other data.

1. Verify the requester's control of the signup email before disclosing or deleting a record. Do not request additional identity documents unless necessary.
2. Stop pending demo emails for that address. Remove the entry through the owner-authenticated Supabase dashboard. The signup credential intentionally cannot delete rows; do not expand its privileges for this procedure.
3. Remove associated copies from owner exports, mailing tools and any other locations actually used. Restrict and retain only information required by a documented legal obligation; explain any exception to the requester. Do not claim that a database deletion also removes CSV exports or provider backups.
4. Explain applicable backup expiry and restoration handling based on the actual provider settings. Ensure a restore does not silently reintroduce deleted entries. Avoid retaining the original request or exported email indefinitely just as proof of deletion.
5. Confirm completion and explain any remaining retention and reason. Never promise immediate deletion from every system unless that is verified.

## Required before public launch

- Publish the actual business identity and privacy officer's title and monitored contact details, and link the request route from the form and success state.
- Publish a plain-language privacy notice covering purposes, collected information, providers, processing outside Quebec, access/correction/withdrawal requests, complaints and retention.
- Set and implement a concrete retention schedule, including exports, requests and backups. Review whether a privacy impact assessment is required for processing outside Quebec.
- Configure withdrawal handling in the sending system before sending demo emails. General marketing requires its own appropriate consent.
- Review the notice and operations for applicable Quebec privacy law and CASL. The checkbox and schema alone do not establish compliance.

References: [CAI collection guidance](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/collecte-renseignements-personnels_entreprises), [privacy officer](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/responsable-protection-renseignements-personnels-entreprise), [retention and destruction](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/conservation-destruction-renseignements-personnels).
