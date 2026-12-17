import { createBrowserRouter, createRoutesFromElements, isRouteErrorResponse, Link, Route, RouterProvider, useRouteError } from 'react-router-dom';
import { useTranslation } from 'react-i18next'
import './App.css'
import { Settings } from './pages/Settings'
import { Library } from './pages/Library'
import { Home } from './pages/Dashboard'
import { Layout } from './Layout';
import { Login } from './pages/Login'
import { Register } from './pages/Register';
import { ChangePassword } from './pages/ChangePassword';
import { QuestionBuilder } from './pages/QuestionBuilder'
import { FormTest } from './pages/FormTest'
import { FormResults } from './pages/FormResults'

function RouteError() {
  const { t } = useTranslation()
  const error = useRouteError()
  const missing = isRouteErrorResponse(error) && error.status === 404
  return (
    <main className="grid min-h-dvh place-content-center gap-3 p-4 text-center">
      <h1 className="text-xl font-semibold">{t(missing ? "shared:pageMissing" : "shared:pageFailed")}</h1>
      <Link to="/" className="text-primary underline">{t("shared:home")}</Link>
    </main>
  )
}

// The data router supports blocking navigation for drafts and active tests.
const router = createBrowserRouter(createRoutesFromElements(
  <Route errorElement={<RouteError />}>
    <Route path="/login" element={<Login />} />
    <Route path="/register" element={<Register />} />
    <Route element={<Layout />}>
      <Route path="/" element={<Home />} />
      <Route path="/library" element={<Library />} />
      <Route path="/forms/:formId/questions" element={<QuestionBuilder />} />
      <Route path="/forms/:formId/test" element={<FormTest />} />
      <Route path="/forms/:formId/results/:responseId?" element={<FormResults />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/settings/change/password" element={<ChangePassword />} />
    </Route>
  </Route>
))

function App() {
  return <RouterProvider router={router} />
}

export default App
