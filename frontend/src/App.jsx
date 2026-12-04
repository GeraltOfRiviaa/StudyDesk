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

// The data router supports blocking navigation while the question builder has a draft.
const router = createBrowserRouter(createRoutesFromElements(
  <>
    <Route path="/login" element={<Login />} />
    <Route path="/register" element={<Register />} />
    <Route element={<Layout />}>
      <Route path="/" element={<Home />} />
      <Route path="/library" element={<Library />} />
      <Route path="/forms/:formId/questions" element={<QuestionBuilder />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/settings/change/password" element={<ChangePassword />} />
    </Route>
  </>
))

function App() {
  return <RouterProvider router={router} />
}

export default App
