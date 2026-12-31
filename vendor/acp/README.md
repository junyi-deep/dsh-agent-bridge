# ACP integration

Adapted from [dsh-acp-adapter 0.4.0-rc.1.4](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter/tree/0c54bdfd998d1b3f076b973b3f303c6242a6ddc5). See [LICENSE](LICENSE), [NOTICE](../../NOTICE) and [icon credits](assets/agent-icons/NOTICE.md).

Agent Bridge owns this source. Update protocol code and host integration here. Keep the DSH session constructor and shared browser services external. The Bridge entry owns the plugin identity, settings page and lifecycle. The independent settings editor, migration and maintenance CLI are omitted.

- `src/host/composition` integrates profiles, thread recovery, account selection, and runtime status.
- `src/protocol` and `src/runtime` handle ACP wire requests, tool approval and steering.
- `src/host/tools` hosts scoped MCP tools. `src/host/subagent` owns child lifetimes and read-only projections.
- `src/client` supplies conversation controls and activity views. `src/remote/service.ts` defines their internal RPC service.

Run `pnpm build:acp` to regenerate the private RPC descriptors and compile the host and its workers. `pnpm build` also bundles the client and packages the plugin. The Typert contribution uses a separate descriptor name because DSH registers contributions by package. It has no installer entry. Run `pnpm check` to check types, test and verify the packaged lifecycle.
