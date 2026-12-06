// The program first: commands copy its help and error settings when they are created
import { program } from 'commander'
import './program'

import './dev'
import './build'
import './serve'
import './link'
import './map'
import './releases'
import './check'
import './generate-types'
import './create'
import './doctor'
import './completion'

// Positional options for the program (only before a command: `--version`), so a command gets every option typed
// after its name, and `sail releases sign … --json` is sign's. Set once the commands exist: they do not inherit it
program.enablePositionalOptions()
