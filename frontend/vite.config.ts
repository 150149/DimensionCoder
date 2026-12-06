import {fileURLToPath} from 'node:url'
import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'

const motionMockPath = fileURLToPath(new URL('./src/tests/mocks/framer-motion.tsx', import.meta.url))

export default defineConfig({
    plugins: [react()],
    base: '/',
    server: {
        proxy: {
            '/api': {target: 'https://127.0.0.1:8501', secure: false},
            '/sse': {target: 'https://127.0.0.1:8501', ws: false, secure: false},
        },
    },
    build: {
        outDir: 'dist',
        rollupOptions: {
            output: {
                manualChunks: {
                    monaco: ['monaco-editor', '@monaco-editor/react'],
                    react: ['react', 'react-dom', 'react-router-dom'],
                },
            },
        },
    },
    test: {
        environment: 'jsdom',
        setupFiles: ['src/test-setup.ts'],
        fileParallelism: false,
        alias: [{find: 'framer-motion', replacement: motionMockPath}],
        exclude: ['node_modules/**', 'dist/**', 'tests/visual/**', 'tests/e2e/**'],
    },
})
