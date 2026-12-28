# Website QA Automation v2
Reusable production QA scanner + functional testing powered by Node.js 20+ (22 LTS recommended), Playwright and axe-core. The default target is Megaproject, but the application can scan other authorized websites without source code.
 
## Upgrade from v1
Extract this archive into a new folder and keep your v1 reports/lockfile as a backup. Copy old reports separately if needed. No migration of report data is required. The previous CLI and QA_BROWSER_PATH override are preserved. The new config has mode and profile fields.
 
## 1. Install and run
```bash
npm install
npx playwright install chromium
npm test
npm run qa
```
 
**macOS 13 / custom browser workaround:** If you previously hit `Playwright does not support chromium on mac13-arm64`, you can use an already-installed, compatible Brave browser or Chrome. Skip the bundled browser install and run:
```bash
export QA_BROWSER_PATH="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
npm test
npm run qa
```
Or for Chrome:
```bash
export QA_BROWSER_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
npm test
npm run qa
```
Ensure the browser is supported and updated. Playwright does not guarantee compatibility with arbitrary browser versions. The environment variable applies to that shell session. Update macOS or run the GitHub workflow on a supported machine if local browser compatibility is still a problem.
 
## 2. Change website and mode
The interactive terminal wizard asks for URL, test mode, page limit and authorization:
```bash
npm run qa:interactive
```
For direct automation:
```bash
# Megaproject (technical audit + functional tests)
npm run qa
 
# Other authorized site (automatically switches to generic profile)
npm run qa -- --url https://example.com/ --max-pages 10
 
# Functional only
npm run qa:functional -- --url https://example.com/
 
# Technical audit only
npm run qa:audit -- --url https://example.com/
 
# Explicit profile selection
npm run qa -- --url https://example.com/ --profile generic --mode functional
 
# Custom site-specific functional test definitions
npm run qa -- --url https://example.com/ --profile profiles/example.json --mode all
```
To change the persistent default, edit `baseUrl` in config.json, and keep `profile: "auto"`. URLs must be HTTP(S) and omit credentials, query strings and fragments. Hostnames entered without a scheme use HTTPS. Use the site's final exact origin (including www if applicable); cross-origin redirects are intentionally not followed as crawl targets. Auto profile picks Megaproject only for https://www.megaproject.com. If the URL override changes origin, previous origin-specific profile and seed paths are not silently inherited. Explicit custom profiles must declare the exact target origin.
 
## 3. Coverage
**All** (default) includes technical and functional; **audit** runs technical checks only, **functional** skips SEO/axe/image/overflow checks but retains navigation and runtime/network diagnostics.
 
Technical checks from v1:
- Bounded same-origin page discovery; internal 404/410 and HTTP failures for visited targets.
- Browser JavaScript exceptions, console errors, failed resources, missing/failed images.
- Document title, description, canonical, language, heading hierarchy, accessible names, axe-core WCAG A/AA rules, horizontal overflow.
- Desktop/mobile viewports, browser timing, screenshot evidence.
 
Generic functional checks on a new website:
- HTTP public navigation and visible page content on tested routes.
- Native required and email format constraints when present. These are detached-clone checks with no submission, not validation of application/backend rules.
- Internal link destinations visited within the page cap; skipped cases and unvisited links are NOT passes.
 
Megaproject profile adds:
- Plant, Infrastructure, Building category click → selected state → panel with article link.
- Load more articles → unique visible article link count grows.
- Sponsor pagination → counter increments and visible publisher links change; skips if an unambiguous button pair is not found.
- Publisher search → actual result list narrows and retains the selected publisher, using a publisher from live results.
- Location filter → select India, verify selected label and article links change. Does not establish geographic accuracy of each article.
- Open current public news article → verify route and visible heading; headline matching when image alt provides the title.
- Visited article route → visible heading.
- Login UI → expected password field visibility, a configurable assertion (may require adjustment if the site switches to a different authentication design).
 
Each test has stated expectations and reproduction steps. Site-specific interactions use the observed Megaproject homepage controls; they have not all been executed through this standalone v2 runner. Sorting can be defined using a custom test with selectOption and subsequent order assertions (e.g. expected first item text); no automatic claim that a sort is correct. Public data, report, subscription, contact and login pages are included in the seed list, but pricing accuracy, active subscriptions, account creation, sign-in, password reset, downloads, purchases and server-side form validation are **not** tested by default. They require separately defined expected behavior and, for state-changing actions, an approved staging/test environment.
 
## 4. Add your own functional profiles
Copy `profiles/example.json`, set name and exact origin. Add public seed paths and journeys. A journey declares its starting path, viewport (desktop/mobile/all), unique id, and sequential steps using CSS selectors. The runner auto-enqueues journey paths within the page cap. Journeys are run in declared order in the same page context, so reset a filter or field if later tests depend on its original state. Keep selectors stable and use assertions after interactions. For example:
```json
{
  "name":"my-site",
  "origin":"https://example.com",
  "seedPaths":["/"],
  "journeys":[
    {
      "id":"search-filter",
      "name":"Search narrows results",
      "path":"/",
      "device":"desktop",
      "steps":[
        {"type":"fill","selector":"input[type=search]","value":"Example"},
        {"type":"textIncludes","selector":".result:visible","value":"Example"}
      ]
    }
  ]
}
```
This is an illustrative template; selectors must match your actual website. Supported step types:
 
| Step | Arguments | Behavior |
|---|---|---|
| visible | selector | Wait for visible element |
| textIncludes | selector, value | Assert text contains expected string |
| attributeEquals | selector, attribute, value | Assert attribute matches |
| valueEquals | selector, value | Assert input value |
| countAtLeast | selector, value (integer) | Assert locator count |
| click | selector | Click a reviewed, allowed control |
| fill | selector, value | Fill a non-sensitive input |
| selectOption | selector, value (option label) | Select native option |
| captureCount | selector, key | Save count |
| countGreater | selector, key | Assert count increased |
| captureHrefs | selector, key | Save visible unique links |
| hrefsChanged | selector, key | Assert visible links changed |
| nativeEmailValidation | selector | Check detached email input clone |
 
No arbitrary JavaScript is accepted in JSON profiles. Some actions are denied by the safety guard. Custom profile operations must be read-only and explicitly reviewed before running. To test GET search that requires a form submission, use a safe, separately reviewed staging suite; this runner blocks form submission. If site uses POST/GraphQL or WebSockets for read-only queries, results may be blocked; don't disable safeguards on production just to make a test pass.
 
## 5. Results
By default, the report is written under `reports/<hostname>/<timestamp>/`:
- report.html: filterable findings and functional test results (passed, failed, skipped, blocked), evidence, steps, page and viewport.
- report.json: structured detailed results and counts for downstream jobs.
- screenshots/: viewport screenshots of audit issues and functional failures.
 
Use `--out reports/quick` to set a fixed destination. Keep report and screenshot folder together. Exit code 0 means completed without findings at threshold; 1 means severity at threshold (functional assertion failures are high); 2 means incomplete/blocked runner or invalid configuration. `--fail-on none` suppresses finding-based failure code but not incomplete status. Skips are not passes. Functional mode does not remove browser error findings. Report counts are per page/viewport, not unique bugs.
 
## 6. GitHub Actions
Put this folder's contents at repository root, push to default branch and enable Actions. The included workflow has manual inputs for URL, mode and max pages, Scheduled production scans are intentionally disabled until you opt in; uncomment the Monday 9 AM PHT cron in the workflow to enable them using config.json. The workflow runs npm test first, then QA and uploads reports as an artifact when available. It is not activated by extracting the archive. Use only authorized targets. Protect report artifacts as external page screenshots and diagnostics can contain content you do not want public.
 
## 7. Safety and limitations
This is not a security scanner/load test. No login credentials, account changes, purchases, messages or form submissions. Browser non-GET/HEAD/OPTIONS traffic is intercepted; WebSockets and service workers are blocked, form submission is prevented, and known action paths/query links are excluded. Fresh contexts, sequential visits, 1.5-second delays and a 15-page default limit reduce load. GET routes or client scripts can still have side effects; only test authorized websites, inspect custom workflows, and use staging for mutations. External websites are not crawled. Scope, route and network guards are conservative and can also affect ordinary page rendering. Failed assertions following blocked traffic are classified as inconclusive, not confirmed defects. Restricted initial access and rate limiting stop the crawl. No bypass of access controls.
 
No automatic business rules, full authenticated testing, sitemap crawler, security checks, visual AI, baseline comparison or Lighthouse/Core Web Vitals in this version. Other sites receive general checks, not invented site-specific workflows. Test results reflect a sampled state; lazy-loaded and dynamic content can be missed, and failures need triage.
 
## 8. Verification
The v2 profile/URL, status classification, report rendering, crawler scope and browser startup error handling unit tests passed in the supplied environment. Local controlled browser fixture tests are included in npm test, but the execution environment lacks a usable Chromium browser binary and restricted downloads previously. Run the full fixture tests locally before trusting unattended scans. No complete v2 functional crawl of Megaproject has been performed here. The separately delivered v1 preliminary live review and generated QA outputs are not checked into this repository.
