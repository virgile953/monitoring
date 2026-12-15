import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

const stages = [
  'Scheduled',
  'Preparing',
  'Verifying archive',
  'Checking backup',
  'Activating release',
  'Waiting for readiness',
  'Recovering previous version',
  'Recovered',
]
export function DemoProgress() {
  const [step, setStep] = useState(0)
  const [running, setRunning] = useState(false)
  useEffect(() => {
    if (!running || step === stages.length - 1) return
    const timer = setTimeout(() => setStep((value) => value + 1), 1500)
    return () => clearTimeout(timer)
  }, [running, step])
  return (
    <Card className="mb-3">
      <CardHeader>
        <CardTitle>Simulation · Native coordinator available</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-xs">
        <p role="status">Simulated update · {stages[step]}</p>
        <p>Previous activity · Server patch completed · Mixed AMD64 and ARM64 rollout completed</p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setRunning(true)
            setStep(1)
          }}
          disabled={running && step < stages.length - 1}
        >
          Simulate failed readiness and recovery
        </Button>
      </CardContent>
    </Card>
  )
}
