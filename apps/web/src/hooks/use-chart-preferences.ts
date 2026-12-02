import { useSyncExternalStore } from 'react'
import {
  type ChartPreferences,
  getChartPreferences,
  subscribeChartPreferences,
} from '@/lib/chart-preferences'

export function useChartPreferences(): ChartPreferences {
  return useSyncExternalStore(subscribeChartPreferences, getChartPreferences, getChartPreferences)
}
