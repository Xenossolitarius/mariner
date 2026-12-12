import { generateTypes } from './generate-types'
import type { GenerateTypesOptions } from '../options'
import { answerTasks } from '../worker-pool'

// The tool that wrote each app's declarations goes to the pool as an event (`sail generate` shows it)
answerTasks<GenerateTypesOptions>(({ options, project }, emit) => generateTypes(options, project, emit))
