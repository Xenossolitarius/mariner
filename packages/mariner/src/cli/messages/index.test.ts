import { describe, it, expect } from 'vitest'
import {
  ENLISTING_NAVIGATORS,
  NO_NAVIGATORS_FOUND,
  NO_SELECTED_NAVIGATORS,
  NAVIGATORS_FOUND,
  SELECT_MARINERS,
  EXITING,
  INVALID_NAVIGATOR_REASON,
  MARINER_DESCRIPTION,
  STARTING_DEV_SERVER,
  STARTING_BUILD,
  GENERATING_TYPES,
  SELECTED_MODE_MESSAGE,
  FOUND_FLEET_CONFIG,
  MARINER_LOADED,
  USING_ALL_IGNORING_SELECTION,
  IGNORING_FLEET_NO_CONFIG,
  SELECT_FLEET,
  RUN_SINGLE_NAVIGATOR,
  WORKING_IN,
  SERVER_READY,
  SERVE_READY,
  SKIPPING_INVALID_NAVIGATORS,
  UNKNOWN_FLEET,
} from './index'
import type { MarinerProject } from '../../setup'

describe('CLI messages', () => {
  describe('static messages', () => {
    it('has ENLISTING_NAVIGATORS', () => {
      expect(ENLISTING_NAVIGATORS).toBe('Enlisting navigators...')
    })

    it('has SELECT_MARINERS', () => {
      expect(SELECT_MARINERS).toBe('Select mariners')
    })

    it('has MARINER_DESCRIPTION', () => {
      expect(MARINER_DESCRIPTION).toContain('Mariner CLI')
    })

    it('has SELECT_FLEET', () => {
      expect(SELECT_FLEET).toBe('Select fleet')
    })

    // Chalk-colored strings should still contain the text content
    it('has NO_NAVIGATORS_FOUND with content', () => {
      expect(NO_NAVIGATORS_FOUND).toContain('No navigators found')
    })

    it('has EXITING with content', () => {
      expect(EXITING).toContain('exiting')
    })

    it('has STARTING_DEV_SERVER with content', () => {
      expect(STARTING_DEV_SERVER).toContain('dev server')
    })

    it('has STARTING_BUILD with content', () => {
      expect(STARTING_BUILD).toContain('Building')
    })

    it('has GENERATING_TYPES with content', () => {
      expect(GENERATING_TYPES).toContain('Generating types')
    })

    it('has FOUND_FLEET_CONFIG', () => {
      expect(FOUND_FLEET_CONFIG).toContain('fleet config')
    })

    it('has MARINER_LOADED', () => {
      expect(MARINER_LOADED).toContain('loaded')
    })

    it('has USING_ALL_IGNORING_SELECTION', () => {
      expect(USING_ALL_IGNORING_SELECTION).toContain('all')
    })

    it('has IGNORING_FLEET_NO_CONFIG', () => {
      expect(IGNORING_FLEET_NO_CONFIG).toContain('fleet')
    })

    it('has RUN_SINGLE_NAVIGATOR', () => {
      expect(RUN_SINGLE_NAVIGATOR).toContain('navigator')
    })

    it('has NO_SELECTED_NAVIGATORS', () => {
      expect(NO_SELECTED_NAVIGATORS).toContain('No selected')
    })
  })

  describe('NAVIGATORS_FOUND', () => {
    it('returns singular form for 1 navigator', () => {
      expect(NAVIGATORS_FOUND([1])).toContain('1 navigator')
    })

    it('returns plural form for multiple navigators', () => {
      expect(NAVIGATORS_FOUND([1, 2, 3])).toContain('3 navigators')
    })

    it('uses count from array length', () => {
      expect(NAVIGATORS_FOUND([])).toContain('0 navigators')
    })
  })

  describe('INVALID_NAVIGATOR_REASON', () => {
    it('names the missing navigator, the only reason an app is invalid', () => {
      expect(INVALID_NAVIGATOR_REASON).toBe('Missing navigator')
    })
  })

  describe('SKIPPING_INVALID_NAVIGATORS', () => {
    it('names the skipped apps and why', () => {
      const projects = [{ mariner: 'app1' }, { mariner: 'app2' }] as MarinerProject[]
      expect(SKIPPING_INVALID_NAVIGATORS(projects)).toContain('Skipping app1, app2: Missing navigator')
    })
  })

  describe('UNKNOWN_FLEET', () => {
    it('names the fleet and the ones that exist', () => {
      expect(UNKNOWN_FLEET('vue', ['react', 'all'])).toContain(
        'No fleet named "vue" in the fleet config (fleets: react, all)',
      )
      expect(UNKNOWN_FLEET('vue', [])).toContain('(fleets: none)')
    })
  })

  describe('SELECTED_MODE_MESSAGE', () => {
    it('returns a message with the mode', () => {
      expect(SELECTED_MODE_MESSAGE('staging')).toContain('Selected mode: staging')
    })
  })

  describe('WORKING_IN', () => {
    it('returns a message with the path', () => {
      expect(WORKING_IN('/my/project')).toContain('Working in: /my/project')
    })
  })

  describe('ready boxes', () => {
    it('list the URL and the navigators, titled by server', () => {
      for (const [box, title] of [
        [SERVER_READY, 'Mariner Dev'],
        [SERVE_READY, 'Mariner Serve'],
      ] as const) {
        const text = box('http://localhost:3000', ['/app1', '/app2'])
        expect(text).toContain(title)
        expect(text).toContain('http://localhost:3000')
        expect(text).toContain('/app1')
        expect(text).toContain('/app2')
      }
    })
  })
})
