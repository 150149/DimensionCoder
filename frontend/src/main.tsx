import React from 'react'
import ReactDOM from 'react-dom/client'
import {BrowserRouter} from 'react-router-dom'
import App from './App'
import MotionProvider from './components/motion/MotionProvider'
import './theme/global.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <BrowserRouter>
            <MotionProvider>
                <App/>
            </MotionProvider>
        </BrowserRouter>
    </React.StrictMode>,
)
