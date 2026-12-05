import { Command } from 'commander'
import { ConfigEnv } from 'vite'

// Wrapper function allowing us to retain TS types
export const options = (program: Command) =>
  program
    .option('-f, --fleet [fleet]', 'Specify the fleet')
    .option('-a, --all', 'Select all navigators (overrides fleet)')
    .option('-m, --mode <mode>', 'Specify the mariner mode')
    .option('-n, --navigator <navigator>', 'Specify single navigator')
    .option('-b, --rootBase <base>', 'Specify base path from which the navigators are served')
    .option('-t, --threads <num>', 'Number of parallel threads (only build and generate', (v: string) =>
      parseInt(v, 10),
    )
    .option('-d, --debug', 'Debug (dev only)')

// The options above as commander passes them to .action() (its own typing is `any`)
export type SharedOptions = {
  fleet?: string | true
  all?: true
  mode?: string
  navigator?: string
  rootBase?: string
  threads?: number
  debug?: true
}
export type ServerCommandOptions = ConfigEnv & SharedOptions
