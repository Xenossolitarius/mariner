<script setup lang="ts">
/** Between two things of a `Flow`: to the right, or down where the flow has no room to stand side by side */
defineProps<{ label?: string; both?: boolean; back?: boolean }>()
</script>

<template>
  <div class="m-arrow" :class="{ both, back }">
    <span v-if="label || $slots.default" class="label"><slot>{{ label }}</slot></span>
    <i class="line" />
  </div>
</template>

<style>
.m-arrow {
  display: flex;
  flex: 1 0 28px;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  align-self: center;
  min-width: 28px;
}

.m-arrow > .label {
  padding: 0 6px 4px;
  line-height: 1.3;
  font-size: 12px;
  text-align: center;
  color: var(--vp-c-text-2);
}

.m-arrow > .line {
  position: relative;
  width: 100%;
  height: 1.5px;
  background: var(--vp-c-text-3);
}

.m-arrow > .line::after,
.m-arrow.both > .line::before {
  content: '';
  position: absolute;
  top: 50%;
  right: 1px;
  width: 7px;
  height: 7px;
  border: solid var(--vp-c-text-3);
  border-width: 1.5px 1.5px 0 0;
  transform: translateY(-50%) rotate(45deg);
}

.m-arrow.back > .line::after,
.m-arrow.both > .line::before {
  right: auto;
  left: 1px;
  transform: translateY(-50%) rotate(-135deg);
}

/* Down: in a column, and in a flow too narrow for a row */
.m-column > .m-arrow {
  flex: 0 0 auto;
  flex-direction: row;
  gap: 8px;
  min-height: 26px;
}

.m-column > .m-arrow > .line {
  width: 1.5px;
  height: 24px;
}

.m-column > .m-arrow > .label {
  order: 2;
  padding: 0;
  text-align: left;
}

.m-column > .m-arrow > .line::after {
  top: auto;
  bottom: 1px;
  right: 50%;
  transform: translateX(50%) rotate(135deg);
}

.m-column > .m-arrow.both > .line::before,
.m-column > .m-arrow.back > .line::after {
  top: 1px;
  bottom: auto;
  left: 50%;
  right: auto;
  transform: translateX(-50%) rotate(-45deg);
}

@container (max-width: 520px) {
  .m-flow:not(.keep) > .m-arrow {
    flex: 0 0 auto;
    flex-direction: row;
    gap: 8px;
    min-height: 26px;
  }

  .m-flow:not(.keep) > .m-arrow > .line {
    width: 1.5px;
    height: 24px;
  }

  .m-flow:not(.keep) > .m-arrow > .label {
    order: 2;
    padding: 0;
    text-align: left;
  }

  .m-flow:not(.keep) > .m-arrow > .line::after {
    top: auto;
    bottom: 1px;
    right: 50%;
    transform: translateX(50%) rotate(135deg);
  }

  .m-flow:not(.keep) > .m-arrow.both > .line::before,
  .m-flow:not(.keep) > .m-arrow.back > .line::after {
    top: 1px;
    bottom: auto;
    left: 50%;
    right: auto;
    transform: translateX(-50%) rotate(-45deg);
  }
}
</style>
