# Waitlist consent and deletion

## Consent record

Current version `demo-waitlist-submit-v4` has no checkbox. The affirmative action is submitting the form with this visible notice:

> By clicking “Join waitlist,” you request a demo invitation by email.

> By continuing, you agree to our Terms of Use and acknowledge our Privacy Policy.

Terms of Use links to `/terms.html`; Privacy Policy links to `/privacy.html`. Both pages identify Justin Lam as operator and publish `justinlam747@gmail.com` as the contact. The success state also links to the privacy policy and a withdrawal/deletion email request. This is permission for the requested demo invitation, not unrelated marketing. The API still requires the affirmative submission marker and current notice version; linking a policy alone does not establish broader email consent.

### Historical wording

Version `demo-waitlist-checkbox-v3` used an unchecked, required checkbox with this wording:

> I agree that Immersive may store my email and email me a demo invitation. This does not subscribe me to other marketing.

The adjacent notice reads:

> Joining creates a waitlist entry, not an account. You can withdraw consent and request deletion of your waitlist entry and associated personal data.

The server requires the current client consent version and records normalized email, registration time and this version. Older cached forms are rejected with a refresh prompt, so prior forms are not relabelled as v4. These records do not prove email ownership. Preserve each version's wording when changing the form. Existing v2 and v3 rows retain their original version and must not be treated as permission for general marketing. Duplicate submissions preserve the original record.

## Owner procedure for withdrawal and deletion

Justin Lam receives requests at `justinlam747@gmail.com`. This is a manual procedure, not an automated deletion feature. The waitlist creates no login account. Do not imply that removing a waitlist entry deletes a future product account, its projects or its other data. The published retention purpose ends when the demo request is fulfilled or the waitlist closes; the owner must review and remove records at those points, not just when someone asks. No automatic expiry job is implemented.

1. Verify the requester's control of the signup email before disclosing or deleting a record. Do not request additional identity documents unless necessary.
2. Stop pending demo emails for that address. Remove the entry through the owner-authenticated Supabase dashboard. The signup credential intentionally cannot delete rows; do not expand its privileges for this procedure.
3. Remove associated copies from owner exports, mailing tools and any other locations actually used. Restrict and retain only information required by a documented legal obligation; explain any exception to the requester. Do not claim that a database deletion also removes CSV exports or provider backups.
4. Explain applicable backup expiry and restoration handling based on the actual provider settings. Ensure a restore does not silently reintroduce deleted entries. Avoid retaining the original request or exported email indefinitely just as proof of deletion.
5. Confirm completion and explain any remaining retention and reason. Never promise immediate deletion from every system unless that is verified.

## Required before public launch

- Review the published Terms of Use and Privacy Policy drafts for actual business practices and applicable law. Confirm the published contact mailbox is monitored.
- Set and implement a concrete retention schedule, including exports, requests and backups. Review whether a privacy impact assessment is required for processing outside Quebec.
- Configure withdrawal handling in the sending system before sending demo emails. General marketing requires its own appropriate consent.
- Confirm provider contracts, backup retention and any required assessment for processing outside Quebec. Obtain any additional required sender identification/contact details before sending commercial emails; an email address alone is not a full CASL compliance assessment.
- Review the notice and operations for applicable Quebec privacy law and CASL. The linked policies and schema alone do not establish compliance.

References: [CAI collection guidance](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/collecte-renseignements-personnels_entreprises), [privacy officer](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/responsable-protection-renseignements-personnels-entreprise), [retention and destruction](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/conservation-destruction-renseignements-personnels).
