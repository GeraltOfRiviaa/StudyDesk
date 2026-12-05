import { createBrowserRouter, createRoutesFromElements, Route, RouterProvider } from 'react-router-dom';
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

// The data router supports blocking navigation for drafts and active tests.
const router = createBrowserRouter(createRoutesFromElements(
  <>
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
  </>
))

function App() {
  return <RouterProvider router={router} />
}

export default App
