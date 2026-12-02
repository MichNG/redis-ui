import React from 'react'
import { fireEvent, render, screen } from 'uiSrc/utils/test-utils'

import { QuickSearch } from './QuickSearch'
import { useQuickSearch } from '../../hooks/useQuickSearch'

jest.mock('../../hooks/useQuickSearch', () => ({
  useQuickSearch: jest.fn(),
}))

const mockUseQuickSearch = useQuickSearch as jest.Mock

describe('QuickSearch', () => {
  const run = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    mockUseQuickSearch.mockReturnValue({
      run,
      loading: false,
      error: '',
      result: null,
    })
  })

  it('renders the panel and triggers a scan on submit', () => {
    render(<QuickSearch />)

    expect(screen.getByTestId('quick-search-panel')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('quick-search-pattern'), {
      target: { value: 'user:*' },
    })
    fireEvent.click(screen.getByTestId('quick-search-run'))

    expect(run).toHaveBeenCalledWith({
      pattern: 'user:*',
      valueQuery: '',
      count: 20,
    })
  })

  it('renders matching documents', () => {
    mockUseQuickSearch.mockReturnValue({
      run,
      loading: false,
      error: '',
      result: {
        cursor: '0',
        scanned: 12,
        total: 1,
        truncated: false,
        documents: [
          {
            key: 'user:1',
            type: 'hash',
            fields: [{ name: 'email', value: 'a@example.com' }],
          },
        ],
      },
    })

    render(<QuickSearch />)

    expect(screen.getByTestId('quick-search-result-user:1')).toBeInTheDocument()
    expect(screen.getByText(/email=a@example.com/)).toBeInTheDocument()
  })

  it('shows an empty state when nothing matches', () => {
    mockUseQuickSearch.mockReturnValue({
      run,
      loading: false,
      error: '',
      result: {
        cursor: '0',
        scanned: 5,
        total: 0,
        truncated: false,
        documents: [],
      },
    })

    render(<QuickSearch />)

    expect(screen.getByTestId('quick-search-empty')).toBeInTheDocument()
  })
})
