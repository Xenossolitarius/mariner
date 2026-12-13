<script setup lang="ts">
import Diagram from './Diagram.vue'

/** Where each cargo mode gets the data, along the three stations of the ways */
const MODES = [
  { mode: 'build', station: 0, text: 'Runs once, the data is in the code', host: 'Any static host' },
  { mode: 'runtime', station: 1, text: 'sail serve runs it on each request', host: 'Its own small request' },
  { mode: 'inline', station: 1, text: 'sail serve runs it on each request', host: 'Comes with the app’s code' },
  { mode: 'page', station: 1, text: 'Your backend puts it in the page', host: 'No cargo.ts needed' },
]
</script>

<template>
  <Diagram
    label="Where each cargo mode gets its data. Build: at the build, once. Runtime and inline: on the server, on each request. Page: on your backend, in the page."
  >
    <table class="m-modes">
      <thead>
        <tr>
          <th>Mode</th>
          <th>At the build</th>
          <th>On each request</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="{ mode, station, text, host } of MODES" :key="mode">
          <th>
            <code>{{ mode }}</code>
          </th>
          <td v-for="n of [0, 1]" :key="n" :class="{ runs: n === station }">
            <template v-if="n === station"><b>{{ text }}</b><span>{{ host }}</span></template>
          </td>
        </tr>
      </tbody>
    </table>
  </Diagram>
</template>

<style>
.vp-doc .m-modes {
  display: table;
  width: 100%;
  margin: 0;
  border-collapse: separate;
  border-spacing: 8px;
  font-size: 13px;
}

.vp-doc .m-modes :is(tr, th, td) {
  border: 0;
  background: none;
}

.vp-doc .m-modes th {
  padding: 0 4px;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  color: var(--vp-c-text-2);
}

.vp-doc .m-modes tbody th code {
  font-size: 13px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.vp-doc .m-modes td {
  width: 42%;
  border: 1.5px dashed var(--vp-c-divider);
  border-radius: 8px;
  padding: 8px 12px;
}

.vp-doc .m-modes td.runs {
  border: 1.5px solid var(--m-mariner-line);
  background: var(--m-mariner-bg);
}

.vp-doc .m-modes td b {
  display: block;
  font-weight: 600;
  color: var(--m-mariner);
}

.vp-doc .m-modes td span {
  color: var(--vp-c-text-2);
}
</style>
