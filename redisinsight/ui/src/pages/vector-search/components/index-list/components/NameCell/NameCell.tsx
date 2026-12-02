import React from 'react'
import { Text } from 'uiSrc/components/base/text'
import { RiTooltip } from 'uiSrc/components'
import { IndexListRow } from '../../IndexList.types'
import { Badges, EngineBadge, StatusBadge } from './NameCell.styles'

export const NameCell = ({ row }: { row: IndexListRow }) => (
  <RiTooltip content={row.name} position="bottom">
    <div>
      <Text size="s" ellipsis data-testid={`index-name-${row.id}`}>
        {row.name}
      </Text>
      {(row.engine || row.status) && (
        <Badges>
          {row.engine && (
            <EngineBadge data-testid={`index-engine-${row.id}`}>
              {row.engine}
            </EngineBadge>
          )}
          {row.status && (
            <StatusBadge
              $status={row.status}
              data-testid={`index-status-${row.id}`}
            >
              {row.status}
            </StatusBadge>
          )}
        </Badges>
      )}
    </div>
  </RiTooltip>
)
