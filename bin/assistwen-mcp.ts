#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// MCP server over stdio. Nothing sends mail or unsubscribes over MCP.
import { main } from '../src/mcp/server.ts';
main().catch((e) => { console.error(e); process.exit(1); });
