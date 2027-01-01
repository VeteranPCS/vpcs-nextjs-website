# Isolated referral Node build

From the integration worktree with Node 24 dependencies installed, run `node devtest/referral/verify.mjs`. It builds a disposable Next.js app from the checked-out revision. It follows the reviewed imports, uses the public logo and state list, and supplies a synthetic routing map for Colorado. The offline build checks seven dynamic routes and runs Vitest with the network guard. It does not start a server. The existing JSON imports in intake and formPrefill can issue webpack warnings.

Keep the isolated config, proxy, layout and module aliases together. Exclude the root website app and proxy, real routing file, environment files, unrelated public assets and test files from serving bundles. Never use the verifier’s synthetic map for a live assignment.

## Private assembly boundary

Only the separately controlled server assembly can supply the runtime arguments.

- In `assembly.ts`, pass the authenticated request-local `ReferralSource` to `createReferral`. Require independent deployment observation, approved display and staged portrait digest and bytes, and a current operator review and pin.
- In `posts.ts`, pass the reviewed `DevTestReferralRuntime` to `createDevTestReferralRoutes`. It needs the same protected origin, target, operator session and retained selection/attempt, fresh gate, admission and confirmation resolution, current evidence, independent durable reservation and native custody, and approved synthetic routing. Both handlers may execute on different instances. Never depend on module memory for one-use enforcement.
- In `websiteAssembly.ts`, supply the protected capture and independent status bindings to `createWebsiteRoutes`. Select `website: 'selected-agent'` in the authorized source for the Colorado card and customer form. Capture uses the existing one-use operator gate. Enforce the server-side claim even if the browser marker is missing. Status must be read-only, bound to the same request and readable after its claim is consumed. Never obtain status by repeating capture.

For an already admitted request, select `website: 'status-only'` and omit capture. Bind the existing card and separate status pin to the same authenticated request, host and deployment as the status reader. Use `createStatusOnlyRoutes` and leave the other POST handlers unbound. The server chooses this view even when a returning customer has no tab marker. The Colorado link opens read-only status. It grants no new submission attempt.

A customer receipt confirms the original answers and Contact. Only verified readback of the assigned Deal and all six directed relationship checks can confirm assignment. On an uncertain result, reconcile the existing request and keep submission closed.

The checked-in entry points are closed. The offline build proves compilation and refusal without authority. Live provider behavior, deployment isolation and recovery require separate verification.
