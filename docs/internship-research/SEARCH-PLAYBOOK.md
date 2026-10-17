# A focused software internship search

Open [the searchable tracker](tracker.html), or consume [the partitioned JSON](top-200.json). The list contains exactly 200 companies: 25 focus targets, 75 weekly checks and 100 monthly checks. This is an editorial allocation of search effort, not a ranking of employer quality or acceptance odds. It assumes broad software engineering interests and uses Canadian connections as a tie-breaker; degree level and US work authorization are unknown.

The shortlist has 122 startup/growth prospects, 68 established employers and 10 quant firms for software roles. As checked on September 25, 2026, 35 companies have employer-confirmed Summer 2027 evidence, including six with Canadian summer evidence. Another 23 have unverified summer leads. The remaining 142 have other-term, historical or no internship evidence; 96 are exploratory companies with no qualifying internship found. This is a watchlist, not 200 currently hiring summer employers.

Start with companies that have a matching role, then spend a smaller share of your time on product-specific startup outreach. A visually appealing startup directory is useful for discovering companies, but it is weak evidence that they hire interns.

## Where to spend time first

| Track | First companies | Why |
| --- | --- | --- |
| Startup applications plus tailored outreach | [Circleback](https://jobs.ashbyhq.com/circleback), [CTGT](https://jobs.ashbyhq.com/ctgt), [Zip](https://zip.com/careers), [Pylon](https://jobs.ashbyhq.com/pylon-labs), [Deepgram](https://deepgram.com/careers), [Persona](https://withpersona.com/careers) | The snapshot includes employer-confirmed summer software internships. Apply first, then use a relevant project to support a brief conversation. |
| Product and infrastructure applications | [Sierra](https://sierra.ai/careers), [Together AI](https://www.together.ai/careers), [Notion](https://www.notion.com/careers), [Rippling](https://www.rippling.com/careers/open-roles), [Vercel](https://vercel.com/careers), [Figma](https://www.figma.com/careers/) | Concrete summer software openings; individual requirements still matter. |
| Canada summer priority | [Amazon](https://amazon.jobs/en/jobs/10553947/software-development-engineer-intern-summer-2027-can), [DoorDash](https://job-boards.greenhouse.io/doordashcanada/jobs/8170944), [Robinhood](https://careers.robinhood.com/), [Atlassian](https://www.atlassian.com/company/careers/details/26275) | Verified Canadian summer software evidence. Filter to the exact role and location. |
| Canada-connected watchlist | [Cohere](https://cohere.com/careers), [Mercury](https://mercury.com/jobs), [Shopify](https://www.shopify.com/careers), [1Password](https://1password.com/careers), [Wealthsimple](https://www.wealthsimple.com/en-ca/careers), [Stripe](https://stripe.com/jobs/search) | Mixed winter, spring, historical or unverified summer evidence. Do not assume these are open Summer 2027 Canadian roles. |
| Exploratory startup outreach | [Gumloop](https://www.gumloop.com/careers), [Spellbook](https://www.spellbook.legal/careers), [Browserbase](https://jobs.ashbyhq.com/browserbase), [Convex](https://www.convex.dev/jobs), [PostHog](https://posthog.com/careers) | Products with concrete demo or integration opportunities; no qualifying internship was established in this snapshot. Keep these below suitable advertised roles. |

Circleback's [employer-managed YC posting](https://www.ycombinator.com/companies/circleback/jobs/lulIPMP-software-engineering-intern-summer-2027) describes a small team and a summer full-stack opening. CTGT's [YC posting](https://www.ycombinator.com/companies/ctgt/jobs/b3hTkK4-software-engineering-intern-summer-2027) describes a summer software opening and US visa sponsorship. Both pages state willingness to sponsor, but that does not establish individual eligibility. Circleback lists junior year or above.

[Atlassian's Canadian posting](https://www.atlassian.com/company/careers/details/26275) offers a May-August 2027 option and requires work authorization at hire. Its [US posting](https://www.atlassian.com/company/careers/details/26266) excludes F1/J1 students and does not sponsor. Google's Canadian summer software evidence in the original snapshot is PhD-specific. These are examples of why company-level location filtering cannot replace reading the role.

## Queries to use in the tracker

| Query | Result |
| --- | --- |
| `tier:focus` | The first 25 companies |
| `country:CA term:2027` | Companies with a verified Canadian summer posting |
| `country:US term:2027 cohort:startup` | Startup/growth prospects with a verified US summer posting |
| `outreach:yes term:2027` | Tailored outreach targets with an actual summer opening |
| `outreach:yes evidence:other` | Outreach targets with employer-listed internships in other or unknown terms |
| `connection:CA` | Canadian company or internship connections, broader than Canadian jobs |
| `sector:devtools -evidence:none` | Developer/security tools with some internship evidence |
| `"backend" country:CA` | Canadian current internship evidence and a matching searchable phrase |
| `saved:yes` | Your personal shortlist |

All query terms and dropdowns combine with AND. Country plus internship evidence must apply to a posting supporting that evidence class: Zip's Canadian winter role does not make it a Canadian summer match, and a US summer lead does not become Canadian because the company has another Canadian internship. Bare keywords search names, descriptions, sectors and current role titles at company level. Sector labels are editorial; there are no inferred technology-stack, salary, degree or sponsorship filters. Use the explicit role evidence for those decisions.

The detail pane includes a career page, latest observed internship, current role links, why the company was selected, and a project angle. Save companies and track progress/notes locally. Export progress to back it up or import it into another copy of the tracker; importing replaces matching company entries and preserves other entries. “Export filtered companies” produces JSON for the current query. The page works offline; external job links require internet access.

## Search beyond the shortlist

Use the employer page as the final authority. Use public lists for discovery, then resolve the job to the employer or its ATS. Keep these sources bookmarked:

1. [Simplify / Pitt CSC Summer 2027](https://github.com/SimplifyJobs/Summer2027-Internships): broad internship discovery. Read the software section and follow the employer link.
2. [Canadian Tech Internships](https://github.com/negarprh/Canadian-Tech-Internships-2027) and [Canada summer list](https://github.com/michelleokolie/canada-tech-internships-summer-2027): geographic discovery; terms and open/closed status still need verification.
3. [YC jobs](https://www.ycombinator.com/jobs): startup roles and employer-managed company pages. Search internship plus engineering, and inspect US/Canada location and sponsorship fields.
4. [Startups.gallery](https://startups.gallery/): discover products and career pages. Company membership is not internship evidence.
5. Your university's co-op portal: check separately for school-restricted roles. Its private listings are outside this public snapshot.

The [full source directory](job-sources.json) includes 65 sources and access notes. Avoid monitoring every overlapping aggregator daily; use one broad list, one Canada list, YC and your selected employer pages.

Run separate, short web queries rather than a giant Boolean expression:

```text
site:jobs.ashbyhq.com "software" "intern" "2027"
site:job-boards.greenhouse.io "software" "summer 2027"
site:jobs.lever.co "software" "intern" "Canada"
site:ycombinator.com/companies "software engineering intern" "2027"
"COMPANY NAME" ("software engineer intern" OR "software developer intern" OR "software co-op")
```

Search `Summer '27`, `2027 Summer`, `May 2027`, `co-op`, `SDE intern`, `backend intern` and `frontend intern` separately when exact “Summer 2027” searches miss roles. Search engines may interpret Boolean operators inconsistently. A 2027 graduation requirement alone is not a 2027 internship date. “Internal tools” is not an internship. Each company in the tracker has generated search links to reduce repeated typing; those queries are suggestions, not evidence.

## A practical weekly routine

- Check focus-company roles twice a week; apply promptly when the exact role fits your location, dates and degree level. Check the next 75 weekly and the remaining 100 monthly. These are suggested cadences, not scheduled monitors.
- Start with roughly 70% of your time on matching advertised roles, 20% on targeted startup conversations and 10% on exploration. Adjust after two weeks based on qualified responses and interviews, not total applications.
- Pick five startup outreach targets at a time. Read a product page and an engineering article or docs, build or reuse a relevant small artifact, and reference one concrete feature. Use the official application/contact route. Do not mass-message founders.
- Keep a short message: who you are, Summer 2027 availability, one relevant project with a measurable result, why this product interests you, and a simple question about an internship. Replace placeholders with facts; do not invent familiarity or results.
- Record role ID, application date, contact date and next step in notes. Export a backup. Recheck postings before follow-up.

For automated monitoring later, monitor the employer's job feed when available, identify records by employer plus ATS requisition ID, and alert on new matching software internships, changed term/location, or closure. Do not alert on every HTML edit. Use employer-supplied job alerts for dynamic or restricted pages. The delivered tracker contains a dated snapshot and local progress storage; it does not fetch updates or send notifications.

## JSON and maintenance

The JSON is partitioned under `partitions.focus_25`, `partitions.weekly_75` and `partitions.monthly_100`. Each object includes company name, description, career page, latest internship, Summer 2027 evidence, role/source links, rank, suggested cadence and an editorial outreach angle. `has_verified_posting: null` means unconfirmed, not “no.” Future or malformed dates are excluded from latest-record ordering; available raw values and date bases remain in the data. Recognized requisition IDs are deduplicated, with alternate links preserved. Aggregator-only records without a shared identifier may still overlap.

Example using jq:

```sh
jq '.partitions[][] | select(.summer_2027.verified_countries | index("Canada")) | {company_name, career_page, summer_2027}' top-200.json
```

Rebuild the portable HTML and JSON with `python docs/internship-research/build-shortlist.py`. It reads the committed full directory, explicit shortlist refinements and HTML template. It does not perform network research. Validate with `node docs/internship-research/verify-tracker.mjs` after installing the repository's existing development dependencies and Playwright browser. The original full directory is retained as a snapshot; focused corrections and newly checked primary pages live in `shortlist-refinements.json`.
