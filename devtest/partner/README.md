# Offline partner rehearsal

Run `node devtest/partner/verify.mjs` from this worktree with the existing Node 24 dependencies and Chromium installed. An optional directory argument saves screenshots containing fictional information. Run `npm test -- devtest/partner` for the unit checks.

The harness serves synthetic fixtures in memory with Playwright network access off. It models a signed-out visit, a server-selected fictional identity and a changed assignment. It supplies the missing Fetch Metadata header only for its intercepted, same-origin top-level page. Chromium supplies the POST origin. No live sign-in, notification or CRM action occurs. The fixture is outside both website entry points. Do not package the simulated session or route for deployment.

Only an intentional View Lead action can record a view or return contact details. A second look requires another deliberate action without a second acknowledgment. The first progress request is due the next calendar day at 10 a.m. Eastern. A failed contact attempt uses the supplied business date plus three calendar days. A separately chosen meeting date is a fictional example with no assumed CRM stage mapping. Later dispatch times require independent evidence. Reminder projections distinguish eligibility and confirmed handoff. They never start timers or send messages.

A live implementation would require a separately authorized identity provider, current assignment, session change handling, durable conditional updates and independent readback. Replace the client port whenever the session changes. The fixture deliberately uses memory scoped to one test.
