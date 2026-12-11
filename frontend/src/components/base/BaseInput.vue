<template>
    <div class="flex flex-col gap-1.5">
        <label v-if="label" :for="inputId" class="text-sm font-medium text-slate-700">
            {{ label }}
        </label>

        <input :id="inputId" v-model="modelValue" :type="type" :placeholder="placeholder" :disabled="disabled"
            v-bind="$attrs"
            class="w-full rounded-lg border px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 transition focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
            :class="[
                error
                    ? 'border-red-400 focus:border-red-500 focus:ring-red-500/20'
                    : 'border-slate-300 bg-white focus:border-indigo-500 focus:ring-indigo-500/20',
            ]" />

        <p v-if="error" class="text-xs text-red-600">
            {{ error }}
        </p>
    </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'

defineOptions({
    inheritAttrs: false,
})

const props = withDefaults(
    defineProps<{
        id?: string
        label?: string
        type?: string
        placeholder?: string
        error?: string
        disabled?: boolean
    }>(),
    {
        type: 'text',
        disabled: false,
    },
)

const modelValue = defineModel<string | number>()
const generatedId = useId()
const inputId = computed(() => props.id ?? generatedId)
</script>
