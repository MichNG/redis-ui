import styled from 'styled-components'

const statusColor = (status?: string): string => {
  switch ((status ?? '').toLowerCase()) {
    case 'ready':
      return '#2e7d32'
    case 'building':
      return '#ed6c02'
    case 'stale':
      return '#757575'
    case 'error':
      return '#c62828'
    default:
      return '#607d8b'
  }
}

export const Badges = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
`

export const EngineBadge = styled.span`
  font-size: 10px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 8px;
  text-transform: lowercase;
  background: rgba(38, 132, 255, 0.14);
  border: 1px solid rgba(38, 132, 255, 0.4);
`

export const StatusBadge = styled.span<{ $status?: string }>`
  font-size: 10px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 8px;
  text-transform: lowercase;
  color: #fff;
  background: ${({ $status }) => statusColor($status)};
`
