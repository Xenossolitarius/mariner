<script setup lang="ts">
import { ref } from 'vue'
import { HelmLink, useHelmNavigate, useLeaveGuard } from 'mariner-fe/helm/vue'
import { routes } from './routes'

const message = ref('')
const navigate = useHelmNavigate()

// A message not sent yet: asked before any navigation that leaves this page (a link of any app, back and forward,
// another app's navigate()), while the form is mounted. false refuses it: the URL stays, nothing re-renders
useLeaveGuard(() => !message.value.trim() || confirm('Leave without sending your message?'))

const send = () => {
  message.value = ''
  // As help: a typed name of its own routes (MarinerRoutes), as another app would link to it
  navigate('help:index')
}
</script>

<template>
  <section class="help" data-testid="help-contact">
    <h1>Write to us</h1>
    <form @submit.prevent="send">
      <label>
        <span>Your message</span>
        <textarea v-model="message" name="message" rows="4" autofocus></textarea>
      </label>
      <button type="submit" :disabled="!message.trim()">Send</button>
    </form>
    <p><HelmLink :routes="routes" to="index">All topics</HelmLink></p>
  </section>
</template>

<style scoped>
.help label {
  display: flex;
  flex-direction: column;
  gap: 0.25em;
}
</style>
