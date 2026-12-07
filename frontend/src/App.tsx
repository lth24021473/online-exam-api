import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import ErrorBoundary from './components/ErrorBoundary'
import { AccountProfileProvider } from './profile/AccountProfileProvider'
import AppRouter from './router/AppRouter'
import { ThemeProvider } from './theme/ThemeProvider'
import './App.css'
import './Exams.css'

export default function App() {
  return (
    <ThemeProvider>
      <ErrorBoundary>
        <BrowserRouter>
          <AuthProvider>
            <AccountProfileProvider>
              <AppRouter />
            </AccountProfileProvider>
          </AuthProvider>
        </BrowserRouter>
      </ErrorBoundary>
    </ThemeProvider>
  )
}
