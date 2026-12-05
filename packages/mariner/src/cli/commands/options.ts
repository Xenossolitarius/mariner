import type { Command } from 'commander'

/**
 * `--rootBase` as every command uses it: a path segment without surrounding slashes
 * (`/cdn/` → `cdn`), since URLs are built as `/${rootBase}/…` and files go to `dist/${rootBase}`
 */
export const normalizeRootBase = (value: string) => value.trim().replace(/^\/+|\/+$/g, '')

const parseInteger = (value: string) => parseInt(value, 10)

/** Which apps a server command runs, and how: the options dev, build and generate share */
export type SelectionOptions = {
  fleet?: string | true
  all?: true
  navigator?: string
  mode?: string
  rootBase?: string
}

/** The options of `SelectionOptions`, on a server command */
export const selectionOptions = (command: Command) =>
  command
    .option('-f, --fleet [fleet]', 'Specify the fleet')
    .option('-a, --all', 'Select all navigators (overrides fleet)')
    .option('-m, --mode <mode>', 'Specify the mariner mode')
    .option('-n, --navigator <navigator>', 'Specify single navigator')
    .option('-b, --rootBase <base>', 'Specify base path from which the navigators are served', normalizeRootBase)

export const portOption = (command: Command, defaultPort: number) =>
  command.option('-p, --port <port>', 'Specify a port number', parseInteger, defaultPort)

export const threadsOption = (command: Command) =>
  command.option('-t, --threads <num>', 'Number of parallel threads', parseInteger)
