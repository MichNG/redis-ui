export interface WelcomeScreenProps {
  /**
   * Callback when "Try with sample data" button is clicked.
   */
  onTrySampleDataClick?: () => void

  /**
   * Callback when "Create index" button is clicked.
   */
  onUseMyDatabaseClick?: () => void

  useMyDatabaseText?: string

  useMyDatabaseDisabled?: {
    tooltip: string
  }

  /** Hide the sample-data action when the engine cannot create vector sample indexes. */
  showSampleData?: boolean
}

export interface Feature {
  icon: string
  title: string
  description: string
}
