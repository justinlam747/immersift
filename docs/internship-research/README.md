# Software engineering internships: Canada and United States

Snapshot: 2026-09-25T00:58:22+00:00 (September 24, 2026 in Toronto).

For a narrower search, open the [200-company tracker](tracker.html), [partitioned shortlist JSON](top-200.json), and [search/outreach playbook](SEARCH-PLAYBOOK.md). The shortlist separates 25 focus targets, 75 weekly checks and 100 monthly checks, with saved companies, progress, notes, filters and JSON exports. It includes focused primary-source refinements checked on September 25. It is a snapshot with local tracking, not a scheduled monitoring service.

- [Full partitioned JSON](internship-directory.json): 2,212 company objects, 2,090 posting records, and 65 discovery sources.
- [Summer 2027 JSON](summer-2027.json): 432 employer-confirmed Canada/US listing records and 458 source-reported records that still need verification. Remote roles with unconfirmed geography are separate.
- [Job sources JSON](job-sources.json): public lists, job boards, startup directories, investor portfolios, ATS documentation, and university portals with access notes.

The company directory includes all 1,355 profiles from the [startups.gallery sitemap](https://startups.gallery/sitemap.xml), 225 selected major employers, and additional employers found in internship feeds. These groups overlap. Each company appears once; its `groups` array preserves gallery membership. Categories are organizational labels, not assertions about current unicorn valuation or ownership.

Each company has `company_name`, `what_they_do`, `career_page`, `last_intern_position`, and `summer_2027`, plus links and evidence. All gallery and selected major-employer records have descriptions. 29 gallery companies have no verified career-page link; those fields are null and include a search fallback. Additional feed employers may also have missing descriptions or career links.

`last_intern_position` is the most recent dated software internship found in the inspected sources, not a complete employment history. Posting dates, aggregator dates, and ATS update dates are labeled separately. A null value means unknown, not that the company never hires interns.

`summer_2027.has_verified_posting` is true only when an inspected employer listing supports the term and target geography. Otherwise it is null. The Summer 2027 file separates employer-confirmed listings from aggregator-reported leads; a 2027 graduation requirement alone is not sufficient evidence. Companies with only non-summer evidence are not counted as confirmed Summer 2027 employers.

The full posting set includes other terms and unscheduled internships. Removed listings and past terms are placed in a separate partition. Employer confirmation establishes that a posting was observable at collection time; it does not guarantee that applications remain open or that a candidate meets eligibility requirements. Links and hiring status can change.

Coverage is broad, not exhaustive. Public feeds overlap and can contain stale information. Recognized ATS job identities, Workday requisitions, and canonical URLs are deduplicated, but aggregator-only links can still overlap with employer postings. School-only, login-restricted, private and unadvertised roles are not enumerated. No applications or account registrations were submitted.

Primary discovery inputs include [Simplify/Pitt CSC](https://github.com/SimplifyJobs/Summer2027-Internships), [Vansh/CSCareers](https://github.com/vanshb03/Summer2027-Internships), [Canadian Tech Internships](https://github.com/negarprh/Canadian-Tech-Internships-2027), [SpeedyApply](https://github.com/speedyapply/2027-SWE-College-Jobs), [ApplyGuy](https://github.com/ApplyGuy/2027-Internships), and the gallery. Individual employer evidence URLs are attached to each posting. Feed snapshot URLs and checksums are recorded in metadata.

Validation: JSON parsing, unique company/posting IDs, complete gallery sitemap coverage, valid HTTP(S) links, all posting-to-company references, company-to-posting references, Summer 2027 evidence requirements, target-country partitions, shortlist consistency, and summary counts. Application tests are not relevant to these research-only artifacts.
