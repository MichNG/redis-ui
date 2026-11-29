import { cloneDeep } from 'lodash'

import { cleanup, mockedStore, renderHook } from 'uiSrc/utils/test-utils'
import { isAzureEntraIdEnabledSelector } from 'uiSrc/slices/app/features'
import { useAzureAuth } from 'uiSrc/components/hooks/useAzureAuth'
import { AddDbType } from 'uiSrc/pages/home/constants'

import { useConnectivityOptions } from './useConnectivityOptions'

jest.mock('uiSrc/slices/app/features', () => ({
  ...jest.requireActual('uiSrc/slices/app/features'),
  isAzureEntraIdEnabledSelector: jest.fn().mockReturnValue(false),
}))

jest.mock('uiSrc/components/hooks/useAzureAuth', () => ({
  useAzureAuth: jest.fn().mockReturnValue({
    initiateLogin: jest.fn(),
    cancelLogin: jest.fn(),
    loading: false,
    account: null,
  }),
}))

let store: typeof mockedStore

beforeEach(() => {
  cleanup()
  store = cloneDeep(mockedStore)
  store.clearActions()
  jest.clearAllMocks()
})

const mockedIsAzureEntraIdEnabledSelector =
  isAzureEntraIdEnabledSelector as unknown as jest.Mock
const mockedUseAzureAuth = useAzureAuth as jest.Mock

describe('useConnectivityOptions', () => {
  const mockOnClickOption = jest.fn()
  const mockInitiateLogin = jest.fn()
  const mockCancelLogin = jest.fn()

  beforeEach(() => {
    mockedUseAzureAuth.mockReturnValue({
      initiateLogin: mockInitiateLogin,
      cancelLogin: mockCancelLogin,
      loading: false,
      account: null,
    })
  })

  it('should not include an Azure option', () => {
    mockedIsAzureEntraIdEnabledSelector.mockReturnValue(true)

    const { result } = renderHook(() =>
      useConnectivityOptions({ onClickOption: mockOnClickOption }),
    )

    const options = result.current
    const azureOption = options.find((opt) => opt.type === AddDbType.azure)

    expect(azureOption).toBeUndefined()
  })




  it('should use onClickOption for non-Azure options', () => {
    mockedIsAzureEntraIdEnabledSelector.mockReturnValue(true)

    const { result } = renderHook(() =>
      useConnectivityOptions({ onClickOption: mockOnClickOption }),
    )

    const sentinelOption = result.current.find(
      (opt) => opt.type === AddDbType.sentinel,
    )

    sentinelOption?.onClick()

    expect(mockOnClickOption).toHaveBeenCalledWith(AddDbType.sentinel)
    expect(mockInitiateLogin).not.toHaveBeenCalled()
  })


  it('should return loading = false for non-Azure options', () => {
    mockedIsAzureEntraIdEnabledSelector.mockReturnValue(true)

    const { result } = renderHook(() =>
      useConnectivityOptions({ onClickOption: mockOnClickOption }),
    )

    const nonAzureOptions = result.current.filter(
      (opt) => opt.type !== AddDbType.azure,
    )

    nonAzureOptions.forEach((option) => {
      expect(option.loading).toBe(false)
    })
  })

  it('should include all non-Azure options regardless of Azure flag', () => {
    mockedIsAzureEntraIdEnabledSelector.mockReturnValue(true)

    const { result } = renderHook(() =>
      useConnectivityOptions({ onClickOption: mockOnClickOption }),
    )

    const sentinelOption = result.current.find(
      (opt) => opt.type === AddDbType.sentinel,
    )
    const softwareOption = result.current.find(
      (opt) => opt.type === AddDbType.software,
    )
    const importOption = result.current.find(
      (opt) => opt.type === AddDbType.import,
    )

    expect(sentinelOption).toBeDefined()
    expect(softwareOption).toBeDefined()
    expect(importOption).toBeDefined()
  })


  it('should return onCancel = undefined for non-Azure options', () => {
    mockedIsAzureEntraIdEnabledSelector.mockReturnValue(true)

    const { result } = renderHook(() =>
      useConnectivityOptions({ onClickOption: mockOnClickOption }),
    )

    const nonAzureOptions = result.current.filter(
      (opt) => opt.type !== AddDbType.azure,
    )

    nonAzureOptions.forEach((option) => {
      expect(option.onCancel).toBeUndefined()
    })
  })

})
