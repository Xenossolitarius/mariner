import { program } from 'commander'
import { MARINER_DESCRIPTION } from '../messages'
import { cliVersion } from '../version'

import './dev'
import './build'
import './serve'
import './map'
import './generate-types'

program.name('sail').description(MARINER_DESCRIPTION).version(cliVersion())
