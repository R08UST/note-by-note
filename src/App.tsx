import { PanelBoundary } from './ui/PanelBoundary'
import { PracticeApp } from './ui/PracticeApp'

export default function App() {
  return (
    <PanelBoundary name="Note by Note">
      <PracticeApp />
    </PanelBoundary>
  )
}
