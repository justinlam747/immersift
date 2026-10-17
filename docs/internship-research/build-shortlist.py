"""Build the curated watchlist and its portable, offline search page.

Run from any directory: python docs/internship-research/build-shortlist.py
The full directory remains an immutable research snapshot.
"""
import json
import re
from collections import Counter
from datetime import date
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse

ROOT = Path(__file__).resolve().parent

# Editorial selection, not an estimate of hiring probability or company value.
# Every entry must match an exact company name in the research snapshot.
SECTORS = {
    "fintech": "Zip|Stripe|Mercury|Ramp|Rippling|Wealthsimple|Plaid|Brex|Gusto|Affirm|Coinbase|Robinhood|Block|Intuit|Toast|Valon|Ambrook|Helcim|KOHO|Neo Financial|Float|RBC|TD|CIBC|Capital One|Bloomberg",
    "ai": "Circleback|CTGT|Sierra|Together AI|Deepgram|Cohere|OpenAI|Anthropic|Scale AI|Hugging Face|Perplexity|Glean|Harvey|Fireworks AI|Anyscale|Baseten|Cartesia|Exa|Composio|LlamaIndex|Hebbia|Decagon|InstaLILY AI|Ada|Gumloop|Spellbook|Replit|Cursor|CodeRabbit|Greptile|Augment Code|Waabi",
    "devtools": "Vercel|1Password|Persona|Sentry|Postman|Docker|Supabase|Temporal|Retool|Render|Fly.io|Convex|Browserbase|Resend|Inngest|LangChain|Firecrawl|Mintlify|Infisical|WorkOS|Stytch|Clerk|PostHog|Semgrep|Serval|Tailscale|Flare|GitHub|GitLab|Cloudflare|Datadog|MongoDB|Confluent|Elastic|Okta|CrowdStrike|Palo Alto Networks|Zscaler|Snyk|Vanta|Arctic Wolf|Sanity|PlanetScale|MotherDuck|Pinecone|Unstructured",
    "data": "Databricks|Snowflake|ClickHouse|Cockroach Labs|SingleStore|Fivetran|dbt Labs|Hightouch",
    "product": "Pylon|Notion|Figma|Shopify|Linear|Airtable|Discord|Webflow|Ashby|Clay|Clio|Jane App|Jobber|D2L|StackAdapt|Faire|PointClickCare|Lightspeed|Klaviyo|HubSpot|Asana|Atlassian|Duolingo|Benchling|Dropbox|Twilio|ServiceNow|Salesforce|Adobe|Autodesk|Intact|Kinaxis|Geotab",
    "platform": "Amazon|Google|Microsoft|Apple|Meta|Netflix|Uber|Lyft|DoorDash|Airbnb|Instacart|Spotify|Snap|Pinterest|Reddit|Roblox|TikTok|ByteDance|NVIDIA|AMD|Qualcomm|Cisco|CoreWeave|Cerebras|Samsara|Palantir",
    "robotics": "Waymo|Nuro|Applied Intuition|Figure|Zipline|Skydio|Viam|Tesla|Rivian|Astranis|SpaceX|Clearpath Robotics|Vention|Miovision",
    "gaming": "Epic Games|Electronic Arts|Riot Games|Ubisoft|Unity",
    "quant": "Jane Street|Hudson River Trading|Citadel|Citadel Securities|Optiver|IMC Trading|DRW|Two Sigma|D. E. Shaw|Jump Trading",
}

FOCUS = "Zip|Circleback|CTGT|Sierra|Together AI|Deepgram|Persona|Pylon|Notion|Rippling|Stripe|Mercury|Cohere|Shopify|1Password|Atlassian|Databricks|Vercel|Ramp|Amazon|DoorDash|Robinhood|Google|Microsoft|Figma".split("|")

# Specific companies where a product-grounded conversation is useful. This is a
# recommended approach, never a claim that unsolicited applications are accepted.
OUTREACH = "Circleback|CTGT|Pylon|Zip|Deepgram|Persona|Exa|Composio|Serval|Semgrep|Valon|Ambrook|InstaLILY AI|Gumloop|Spellbook|Browserbase|Convex|PostHog|Resend|Inngest|Firecrawl|Mintlify|Infisical|WorkOS|Clerk|Flare|Helcim|LangChain|Cartesia|Baseten|Greptile|CodeRabbit|Stytch|LlamaIndex|Render|Fly.io|Temporal|Sentry|Tailscale|Hightouch|MotherDuck|Pinecone|Unstructured|Sanity|Ashby|Clay|Decagon|Hebbia".split("|")

FOCUS_REASONS = {
    "Zip": "Procurement software with a verified US summer role and a separate Canadian winter role; useful for full-stack and workflow projects.",
    "Circleback": "A concrete summer full-stack opening and a small team described on its YC page make a tailored product demo worthwhile.",
    "CTGT": "A concrete summer software opening; an AI evaluation or policy-enforcement project can support a specific conversation.",
    "Sierra": "A verified summer agent-software role connects directly to backend, integration and evaluation projects.",
    "Together AI": "Verified summer software roles offer a direct route into model-serving and infrastructure work.",
    "Deepgram": "Its fall/summer software internship is relevant to streaming, APIs and voice application projects.",
    "Persona": "A verified summer software role makes identity, onboarding and security projects relevant.",
    "Pylon": "A verified summer internship at a support-software company makes an integration or triage prototype a useful outreach artifact.",
    "Notion": "Verified summer software hiring plus an accessible product for demonstrating full-stack or collaboration work.",
    "Rippling": "Verified summer software roles; workflow automation and reliable business systems are relevant project themes.",
    "Stripe": "Current software internship evidence includes Canada and the US; confirm the 2027 term on the exact role before applying.",
    "Mercury": "Current spring internship evidence includes Canada and the US; watch for summer rather than relabeling the spring opening.",
    "Cohere": "Current winter software internship evidence includes Canada and the US; relevant for AI platform engineering, with summer still unconfirmed.",
    "Shopify": "A Canadian commerce target with broad product and infrastructure relevance; check the career page for a suitable internship.",
    "1Password": "Canadian security-product target with historical software internship evidence; summer availability is not established here.",
    "Wealthsimple": "Canadian consumer finance target; a good product/backend fit to monitor, without assuming an open summer internship.",
    "Databricks": "Current internship leads in data infrastructure; verify term and eligibility on the employer page.",
    "Vercel": "A verified San Francisco summer software role; a deployed frontend or platform project can directly support the application.",
    "Atlassian": "Verified summer software roles in Canada and the US. The Canadian posting has a separate fall option; inspect location and sponsorship restrictions.",
    "Ramp": "Current software internships span frontend, backend and mobile; the summer term still needs verification.",
    "Amazon": "Verified summer software roles in both Canada and the US make this a high-priority formal application target.",
    "DoorDash": "Verified summer software openings include Canada and the US; prioritize the matching location.",
    "Robinhood": "Verified summer software openings include Canada and the US, with distinct backend, web and mobile paths.",
    "Google": "Verified summer software postings span degree levels; the Canadian evidence in this snapshot is PhD-specific.",
    "Microsoft": "Current Canada/US software internship leads justify monitoring; verify term, degree and location for each role.",
    "Figma": "A verified summer software opening combines product engineering with collaboration and graphics-related systems.",
}

ANGLES = {
    "fintech": "Build a small ledger or workflow demo with idempotent operations, reconciliation and tests; relate it to one published product feature.",
    "ai": "Build a small integration or evaluation demo with a measured baseline, failure cases and latency/cost results; keep the pitch focused on software engineering.",
    "devtools": "Use the product, reproduce one developer-experience issue, then share a minimal fix, integration or benchmark with clear reproduction steps.",
    "data": "Build a reproducible ingestion or query benchmark and explain correctness, latency and cost tradeoffs on a realistic workload.",
    "product": "Prototype one narrowly scoped workflow improvement and show its API, data model and user-facing behavior in a two-minute demo.",
    "platform": "Show a deployed service with load tests, observability and a clear account of a reliability or performance improvement.",
    "robotics": "Show a simulator, telemetry pipeline or embedded-software project with reproducible tests; check each role's location and eligibility restrictions.",
    "gaming": "Share a small playable system or engine/tooling contribution and explain a measured performance improvement.",
    "quant": "Show a correctness-focused systems project or benchmark; prepare algorithms and performance reasoning for the formal interview process.",
}

COMPANY_ANGLES = {
    "Circleback": "Demo a meeting-to-action workflow: ingest a transcript, preserve timestamps, assign action items and test corrections. Explain one useful product edge case.",
    "CTGT": "Build a small policy gate around an LLM workflow, with a labeled test set and an audit trail. Measure false positives and unsupported answers.",
    "Zip": "Build a purchasing approval workflow with policy rules, an audit log and idempotent webhooks. Show how a failed approval or duplicate event is handled.",
    "Pylon": "Prototype support-ticket triage with a human review queue and a reproducible evaluation set. Show how conversation context remains attached to each decision.",
    "Deepgram": "Build a streaming transcription demo; measure end-to-end delay, reconnect behavior and transcript corrections under interrupted audio.",
    "Persona": "Prototype an identity-verification workflow using mock data, explicit state transitions and an audit log. Demonstrate failure recovery without collecting real identity documents.",
    "Exa": "Build a focused search application with a small relevance test set. Compare query strategies and explain the tradeoff between precision, latency and cost.",
    "Composio": "Demo an agent tool integration with permission boundaries, safe retries and mock credential rotation. Explain how it recovers from an expired connection.",
    "Serval": "Prototype an IT request workflow with approval gates, rollback and a human escalation path. Keep the demo narrowly scoped and testable.",
    "Semgrep": "Create a small, well-tested static-analysis rule or integration. Show true-positive and false-positive cases against an example codebase.",
    "Valon": "Build a mortgage-payment simulator with a tested ledger and clear handling of partial payments. Use synthetic data and explain reconciliation choices.",
    "Ambrook": "Prototype expense categorization for a small agricultural business with corrections and a traceable ledger. Explain how the workflow handles uncertain classifications.",
    "InstaLILY AI": "Build a customer-operations agent demo using mock business data, tool-call logs and escalation on uncertainty. Make reliability measurable.",
    "Gumloop": "Build a useful multi-step automation with one custom integration, retries and a visible failure path. Explain why the workflow saves a user time.",
    "Spellbook": "Prototype a clause-review interface using synthetic contracts, grounded citations and human approval. Demonstrate how unsupported suggestions are exposed.",
    "Browserbase": "Demo a browser workflow that survives timeouts and changed page state. Include traces and a clear boundary for human intervention.",
    "Vercel": "Deploy a small application and document one measured improvement to loading, caching or deployment reliability. Link the code and a reproducible before/after test.",
}

def is_intern(title):
    return bool(re.search(r"\b(interns?|internships?|co[- ]?op)\b", title or "", re.I))

def is_software_intern(title):
    if not is_intern(title) or re.search(r"\bhardware\b|\btechnician\b|\bFPGA\b", title, re.I):
        return False
    return bool(re.search(r"software|developer|programmer|full[ -]?stack|front[ -]?end|back[ -]?end|firmware|embedded|site reliability|devops|\bSWE\b|\bSDE\b|(?:platform|infrastructure|web|mobile|iOS|Android|test automation|quality assurance) engineer", title, re.I))

def normalize_dates(record, snapshot_date):
    result = dict(record)
    for field in ("source_posted_date", "employer_date"):
        value = result.get(field)
        if not value:
            continue
        try:
            valid = date.fromisoformat(str(value)[:10]) <= snapshot_date
        except ValueError:
            valid = False
        if not valid:
            result[field + "_raw"] = value
            result[field] = None
            result[field + "_quality"] = "unusable_or_future_relative_to_snapshot"
    return result

def search_url(query):
    return "https://www.google.com/search?" + urlencode({"q": query})

def requisition_key(posting):
    if posting.get("canonical_requisition"):
        return posting["canonical_requisition"]
    parsed = urlparse(posting["url"])
    query = parse_qs(parsed.query)
    job_id = (query.get("gh_jid") or [None])[0]
    if "greenhouse.io" in parsed.netloc:
        job_id = job_id or (query.get("token") or [None])[0] or (re.search(r"/jobs/(\d+)", parsed.path) or [None, None])[1]
    elif parsed.netloc in {"stripe.com", "www.imc.com"}:
        job_id = job_id or (re.search(r"/(\d{7,})/?$", parsed.path) or [None, None])[1]
    if job_id:
        return "greenhouse:" + job_id
    return posting["url"]

def deduplicate(postings):
    groups = {}
    for posting in postings:
        groups.setdefault(requisition_key(posting), []).append(posting)
    result = []
    for key, group in groups.items():
        strongest = max(group, key=lambda p: (p["summer_2027_status"] == "employer_confirmed", p["status"] == "employer_lists_role", p["summer_2027_status"] == "source_reported_unverified", bool(p.get("verification_source"))))
        merged = dict(strongest)
        merged["canonical_requisition"] = key
        merged["alternate_urls"] = list(dict.fromkeys(p["url"] for p in group if p["url"] != strongest["url"]))
        merged["merged_source_ids"] = [p["id"] for p in group]
        # Term/geography stay attached to the strongest observation; merging all
        # countries could turn an unverified location into verified evidence.
        result.append(merged)
    return result

def main():
    directory = json.loads((ROOT / "internship-directory.json").read_text(encoding="utf-8"))
    all_companies = {c["company_name"]: c for group in directory["companies"].values() for c in group}
    snapshot_date = date.fromisoformat(directory["metadata"]["as_of"][:10])
    all_postings = {p["id"]: normalize_dates(p, snapshot_date) for group in directory["postings"].values() for p in group}
    refinements = json.loads((ROOT / "shortlist-refinements.json").read_text(encoding="utf-8"))
    for name, changes in refinements["companies"].items():
        all_companies[name].update(changes)
    for posting_id, changes in refinements["postings"].items():
        all_postings[posting_id].update(changes)
        all_postings[posting_id]["refined_at"] = refinements["checked_date"]
    history_by_company = {}
    for posting in all_postings.values():
        if is_software_intern(posting["title"]) and not posting.get("excluded_from_internship_evidence"):
            history_by_company.setdefault(posting["company_id"], []).append(posting)
    sector_by_name = {name: sector for sector, names in SECTORS.items() for name in names.split("|")}
    selected = list(sector_by_name)
    assert len(selected) == 200, f"Expected exactly 200 companies, got {len(selected)}"
    assert len(selected) == sum(len(names.split("|")) for names in SECTORS.values()), "Duplicate selection"
    assert set(selected) <= all_companies.keys(), set(selected) - all_companies.keys()
    companies = []
    for name in selected:
        original = all_companies[name]
        sector = sector_by_name[name]
        postings = [all_postings[i] for i in original["current_internship_posting_ids"] if i in all_postings and is_software_intern(all_postings[i]["title"]) and not all_postings[i].get("excluded_from_internship_evidence")]
        postings = deduplicate(postings)
        verified = [p for p in postings if p["summer_2027_status"] == "employer_confirmed" and p["countries"]]
        leads = [p for p in postings if p["summer_2027_status"] == "source_reported_unverified" and p["countries"]]
        official = [p for p in postings if p["status"] == "employer_lists_role"]
        last = original.get("last_intern_position")
        history = list(history_by_company.get(original["id"], []))
        if last and is_software_intern(last["title"]) and not all_postings.get(last["id"], {}).get("excluded_from_internship_evidence"):
            history.append(normalize_dates(last, snapshot_date))
        latest = max(history, key=lambda p: max(p.get("source_posted_date") or "", p.get("employer_date") or ""), default=None)
        last_fields = ("id", "title", "url", "locations", "reported_terms", "employer_confirmed_terms", "source_posted_date", "source_date_basis", "source_posted_date_raw", "source_posted_date_quality", "employer_date", "employer_date_basis", "employer_date_raw", "employer_date_quality", "status")
        last = {k: latest.get(k) for k in last_fields} if latest else None
        countries = sorted({country for p in postings for country in p["countries"] if country in ("Canada", "United States")})
        if verified:
            evidence = "verified_2027"
        elif leads:
            evidence = "lead_2027"
        elif official:
            evidence = "other_internship"
        elif postings:
            evidence = "unverified_internship"
        elif last:
            evidence = "historical_only"
        else:
            evidence = "no_internship_found"
        groups = original["groups"]
        canada_connection = "canadian_tech" in groups or "Canada" in countries or "Canada" in (original.get("headquarters") or "") or name == "Tailscale"
        cohort = "quant" if sector == "quant" else "established" if "big_tech_and_established" in groups or name in {"RBC", "TD", "CIBC", "Intact"} else "startup_growth"
        mode = "apply" if verified else "verify" if leads or postings else "explore" if name in OUTREACH else "watch"
        reason = FOCUS_REASONS.get(name) or (f"Selected for {sector} software work. " + {
            "verified_2027": "An employer-confirmed summer internship provides a concrete application path.",
            "lead_2027": "A summer internship lead exists; verify it on the employer page before investing in an application.",
            "other_internship": "The employer lists an internship, but Summer 2027 is not established by the checked evidence.",
            "unverified_internship": "An internship lead was found, but employer availability and summer dates need verification.",
            "historical_only": "A historical internship supports monitoring; a current summer opening is not confirmed.",
            "no_internship_found": "Product relevance supports an exploratory watch, but no qualifying internship was found.",
        }[evidence])
        career = original["career_page"]
        assert career and career.startswith("https://"), name
        domain = urlparse(career).netloc
        company_query = f'"{name}" ("software engineer intern" OR "software developer intern" OR "software co-op") (2027 OR summer)'
        company = {
            "id": original["id"], "company_name": name, "what_they_do": original["what_they_do"],
            "career_page": career, "additional_career_pages": original["additional_career_pages"],
            "website": original["website"], "directory_profile": original.get("directory_profile"),
            "sector": sector, "cohort": cohort, "canada_connection": canada_connection,
            "geography": {"current_internship_countries": countries, "headquarters_from_directory": original.get("headquarters"), "note": "A company connection or headquarters is not job eligibility. Check the exact role."},
            "evidence": evidence, "recommended_action": mode, "outreach_candidate": name in OUTREACH,
            "why_track": reason, "outreach_angle": COMPANY_ANGLES.get(name, ANGLES[sector]), "last_intern_position": last,
            "last_intern_position_basis": "Latest usable source/employer date among available snapshot SWE internship records; unknown if no usable date. Future or malformed dates are retained as raw values and excluded from ordering.",
            "summer_2027": {"has_verified_posting": True if verified else None, "verified_posting_ids": [p["id"] for p in verified], "lead_posting_ids": [p["id"] for p in leads], "verified_countries": sorted({x for p in verified for x in p["countries"]}), "note": "Null means unconfirmed, not that the company will not hire."},
            "postings": [{k: p.get(k) for k in ("id", "title", "url", "countries", "locations", "status", "summer_2027_status", "reported_terms", "employer_confirmed_terms", "source_posted_date", "source_date_basis", "source_posted_date_raw", "source_posted_date_quality", "employer_date", "employer_date_basis", "employer_date_raw", "employer_date_quality", "checked_at", "verification_source", "verification_note", "eligibility_note", "refined_at", "canonical_requisition", "alternate_urls", "merged_source_ids")} for p in postings],
            "career_page_check": original["career_page_check"],
            "search_links": {"internship_search": search_url(company_query), "employer_domain_search": search_url(f'site:{domain} {company_query}'), "team_research": search_url(f'"{name}" engineering team founder blog')},
            "sources": list(dict.fromkeys(original["sources"] + [career] + [p["verification_source"] for p in postings if p.get("verification_source")])), "checked_at": original["checked_at"],
        }
        companies.append(company)
    evidence_order = {name: i for i, name in enumerate(["verified_2027", "lead_2027", "other_internship", "unverified_internship", "historical_only", "no_internship_found"])}
    companies.sort(key=lambda c: (0, FOCUS.index(c["company_name"])) if c["company_name"] in FOCUS else (1, evidence_order[c["evidence"]], not c["canada_connection"], not c["outreach_candidate"], c["company_name"].casefold()))
    for rank, c in enumerate(companies, 1):
        c["rank"] = rank
        c["tier"] = "focus_25" if rank <= 25 else "weekly_75" if rank <= 100 else "monthly_100"
        c["suggested_check_frequency"] = "twice_weekly" if rank <= 25 else "weekly" if rank <= 100 else "monthly"
    curated = {
        "metadata": {
            "title": "200 software internship targets: Canada and the United States",
            "generated_for": "Summer 2027 software engineering internships and targeted startup outreach",
            "snapshot_at": directory["metadata"]["as_of"], "shortlist_date": "2026-09-25",
            "count": 200,
            "assumptions": ["Balanced product, backend and infrastructure interests; no resume or degree level supplied.", "Canadian connections are a tie-breaker; US work authorization is unknown.", "Startup/growth is a prospecting cohort, not a current funding, size or ownership classification."],
            "ranking_method": "Editorial selection of 200 from the larger directory. The first 25 balance concrete summer openings, startup product relevance and Canadian connections. Remaining companies sort by internship evidence, then Canadian connection, then outreach fit, then name. Rank is effort allocation, not hiring odds, compensation, employer quality or investment advice.",
            "evidence_order": list(evidence_order),
            "limits": ["Snapshot, not a live monitoring service. Suggested check frequencies do not schedule anything.", "No internship found does not mean internships are unavailable. Historical records are not open roles.", "Current posting countries may come from source reports; verified summer countries require employer term evidence.", "The shortlist applies a strict internship-title check and excludes ambiguous company identities such as the two Primer businesses.", "Descriptions and original links retain the full directory's source provenance; project angles and ranking are editorial suggestions.", "Do not infer sponsorship, remote eligibility, graduation eligibility or response rates from rank or headquarters."],
            "counts_by_evidence": dict(Counter(c["evidence"] for c in companies)),
            "counts_by_cohort": dict(Counter(c["cohort"] for c in companies)),
            "excluded_records": [{"id": posting_id, **changes} for posting_id, changes in refinements["postings"].items() if changes.get("excluded_from_internship_evidence")],
        },
        "partitions": {tier: [c for c in companies if c["tier"] == tier] for tier in ("focus_25", "weekly_75", "monthly_100")},
    }
    (ROOT / "top-200.json").write_text(json.dumps(curated, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    template = (ROOT / "tracker.template.html").read_text(encoding="utf-8")
    # Escaping '<' prevents a source string from ending the inert JSON script.
    data = json.dumps(curated, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    (ROOT / "tracker.html").write_text(template.replace("__SHORTLIST_JSON__", data), encoding="utf-8")
    print(json.dumps(curated["metadata"]["counts_by_evidence"]))

if __name__ == "__main__":
    main()
