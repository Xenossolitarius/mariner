import { program } from 'commander'
import { MARINER_DESCRIPTION } from '../messages'
import { styleErr } from '../ui'
import { cliVersion } from '../version'
import { ENV, SECRET_ENV } from './options'
import { helpSection, helpStyles } from './help'

// Configured before any command is added: commands copy these settings when they are created
program
  .name('sail')
  .description(MARINER_DESCRIPTION)
  .version(cliVersion())
  // "(Did you mean build?)" after an unknown command or option
  .showSuggestionAfterError(true)
  .configureHelp(helpStyles)
  .configureOutput({ outputError: (text, write) => write(styleErr('red', text)) })
  .addHelpText(
    'after',
    [
      helpSection('Guided setup', [
        'Run sail with no arguments in a terminal: it asks what to do (dev, build, serve…), which apps',
        'and the options, then runs it and prints the command line for next time. Without a terminal,',
        'plain sail runs the dev server, and no command ever prompts (pass --yes to take the last choices).',
      ]),
      helpSection('Workspace config', [
        "fleet.config.ts (or .js, .json) sets the fleets, the apps' defaults and these options, for everyone who",
        'runs sail here (a flag wins, then a variable). sail doctor lists them. What it turns on, a flag turns off',
        'for one run: --no-import-map, --no-proxy.',
      ]),
      helpSection('Environment', [
        `${Object.values(ENV)
          .filter((name) => !SECRET_ENV.includes(name))
          .join(', ')}`,
        'set option defaults (a flag wins); NO_COLOR and FORCE_COLOR control colors.',
        `${ENV.overrideSecret}: the secret sail serve --overrides checks overrides with (sail releases sign).`,
        `${ENV.renderSecret}: the secret callers of sail serve --render's endpoint send (Authorization: Bearer).`,
      ]),
      helpSection('Examples', [
        'sail                     guided setup',
        'sail dev --all           every app on the dev server',
        'sail build -n app1,app2  build two apps',
        'sail dev --help          the options of one command',
      ]),
    ].join('\n'),
  )
