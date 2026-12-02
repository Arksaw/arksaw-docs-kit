// `@arksaw/docs-kit/client`: the read API client and the read commands (CONTRACT.md section 9).
// Runs in a browser as well as in Node: no filesystem, no process, no Node built-ins, only fetch.

export { ApiError, apiUrl, createClient, InvalidRequestError, normaliseSite } from './client';
export type { Client, ClientOptions, Paging } from './client';
export { isReadCommand, readCommands, runReadCommand } from './commands';
export type { ArgumentSpec, CommandIo, CommandSpec, OptionSpec } from './commands';
export type * from './types';
