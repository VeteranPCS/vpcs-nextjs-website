# Isolated referral Node build

Run `node devtest/referral/verify.mjs` from the directory worktree with the existing Node 24 dependencies and local Git object `8f93bb005a6a3150b6e628e0a0da3181464af738`. No install or checkout is required. The directory branch alone lacks the reviewed route factory. Build the assembled project, not the website root.

The verifier creates a disposable directory here, copies the explicit referral entry files, follows the pinned TypeScript imports for ProtectedAgentSelection and createDevTestReferralRoutes, and supplies the public state table and a synthetic Colorado routing map. It uses the installed Next CLI with `build --webpack`, checks the four application paths in the manifest, runs offline Vitest checks and removes only its own temporary directory. The route table should mark all four paths dynamic. No server starts. The existing mock network guard runs in the build and test processes.

The isolated root needs its own Next config, proxy, layout, `@/*` mapping to that root, approved module closure and installed dependencies. Exclude the website app, root proxy, real routing file, environment files, public assets and test files from a serving bundle. The synthetic routing map is for closed verification only. The pinned intake and formPrefill imports produce webpack named JSON export warnings.

## Private assembly boundary

Only the separately controlled server assembly may supply these two arguments in its own copy.

- In `assembly.ts`, pass the authenticated request-local `ReferralSource` to `createReferral`. Require independent deployment observation, approved display and staged portrait digest and bytes, and a current operator review and pin.
- In `posts.ts`, pass the reviewed `DevTestReferralRuntime` to `createDevTestReferralRoutes`. It needs the same protected origin, target, operator session and retained selection/attempt, fresh gate, admission and confirmation resolution, current evidence, independent durable reservation and native custody, and approved synthetic routing. Both handlers may execute on different instances. Never depend on module memory for one-use enforcement.

The checked-in entry points supply neither argument. A closed build proves compilation and refusal without authority. It does not prove native dispatch, deployment protection, operator admission or provider readback.
