<template>
    <div class="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div v-if="title || subtitle || $slots.header" class="border-b border-slate-100 px-6 py-4">
            <slot name="header">
                <h3 v-if="title" class="text-base font-semibold text-slate-900">
                    {{ title }}
                </h3>
                <p v-if="subtitle" class="mt-0.5 text-sm text-slate-500">
                    {{ subtitle }}
                </p>
            </slot>
        </div>

        <div class="p-6">
            <slot />
        </div>

        <div v-if="$slots.footer" class="border-t border-slate-100 bg-slate-50/60 px-6 py-4 rounded-b-xl">
            <slot name="footer" />
        </div>
    </div>
</template>

<script setup lang="ts">
defineProps<{
    title?: string
    subtitle?: string
}>()
</script>
