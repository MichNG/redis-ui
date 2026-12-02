import React, { useMemo, useState } from 'react'
import { useAppDispatch, useAppSelector } from 'uiSrc/slices/hooks'
import { useHistory } from 'react-router-dom'
import cx from 'classnames'
import { useTheme } from '@redis-ui/styles'
import { Environment } from 'apiClient'

import {
  FeatureFlags,
  Pages,
  PermissionAction,
  PermissionResource,
} from 'uiSrc/constants'
import { useDatabaseEnvironment } from 'uiSrc/components/hooks/useDatabaseEnvironment'
import { useInstancePermissions } from 'uiSrc/components/hooks/useInstancePermissions'
import { addMessageNotification } from 'uiSrc/slices/app/notifications'
import { EnvironmentBadge } from 'uiSrc/components/environment-badge'
import { sendEventTelemetry, TelemetryEvent } from 'uiSrc/telemetry'
import { BuildType } from 'uiSrc/constants/env'
import { ConnectionType } from 'uiSrc/slices/interfaces'
import {
  checkDatabaseIndexAction,
  connectedInstanceInfoSelector,
  connectedInstanceOverviewSelector,
  connectedInstanceSelector,
} from 'uiSrc/slices/instances/instances'
import { appInfoSelector } from 'uiSrc/slices/app/info'
import {
  appContextDbIndex,
  clearBrowserKeyListData,
  setBrowserSelectedKey,
} from 'uiSrc/slices/app/context'

import {
  DatabaseOverview,
  FeatureFlagComponent,
  RiTooltip,
} from 'uiSrc/components'
import { RedisToolsTrigger, InsightsTrigger } from 'uiSrc/components/triggers'
import ShortInstanceInfo from 'uiSrc/components/instance-header/components/ShortInstanceInfo'

import { resetKeyInfo } from 'uiSrc/slices/browser/keys'

import { appFeatureFlagsFeaturesSelector } from 'uiSrc/slices/app/features'
import { getConfig } from 'uiSrc/config'
import { appReturnUrlSelector } from 'uiSrc/slices/app/url-handling'
import UserProfile from 'uiSrc/components/instance-header/components/user-profile/UserProfile'
import { useTranslation } from 'uiSrc/i18n'
import { FlexItem, Row } from 'uiSrc/components/base/layout/flex'
import {
  defaultValueRender,
  RiSelect,
} from 'uiSrc/components/base/forms/select/RiSelect'
import { Text } from 'uiSrc/components/base/text'
import { RiIcon } from 'uiSrc/components/base/icons/RiIcon'
import { Link } from 'uiSrc/components/base/link/Link'
import InstancesNavigationPopover from './components/instances-navigation-popover'
import {
  EnvironmentBadgeSlot,
  InstanceHeaderContainer,
} from './InstanceHeader.styles'
import styles from './styles.module.scss'

const riConfig = getConfig()
const { returnUrlBase, returnUrlLabel, returnUrlTooltip } = riConfig.app

export interface Props {
  onChangeDbIndex?: (index: number) => void
}

const InstanceHeader = ({ onChangeDbIndex }: Props) => {
  const { t } = useTranslation()
  const theme = useTheme()
  const {
    name = '',
    host = '',
    port = '',
    username,
    connectionType = ConnectionType.Standalone,
    db = 0,
    id,
    loading: instanceLoading,
    modules = [],
  } = useAppSelector(connectedInstanceSelector)
  const { version } = useAppSelector(connectedInstanceOverviewSelector)
  const { server } = useAppSelector(appInfoSelector)
  const { disabled: isDbIndexDisabled } = useAppSelector(appContextDbIndex)
  const { databases = 0, dbIndexes: serverDbIndexes } = useAppSelector(
    connectedInstanceInfoSelector,
  )
  const returnUrl = useAppSelector(appReturnUrlSelector)
  const {
    [FeatureFlags.redisTools]: redisToolsFeature,
    [FeatureFlags.envDependent]: envDependentFeature,
  } = useAppSelector(appFeatureFlagsFeaturesSelector)
  const isRedisToolsAvailable = !!redisToolsFeature?.flag
  const { environment } = useDatabaseEnvironment()
  const isProductionEnv = environment === Environment.Production

  const history = useHistory()

  const dispatch = useAppDispatch()
  const { canOnInstance, allowedIndexes } = useInstancePermissions()

  // Controlled open state for the DB-index dropdown so the helper tooltip can
  // be suppressed while the list is open (the tooltip would otherwise paint on
  // top of the menu) and so it can be closed when the cluster switcher opens.
  const [isDbIndexOpen, setIsDbIndexOpen] = useState(false)
  const [closeNavSignal, setCloseNavSignal] = useState(0)

  // Switching the browsed logical DB is a **read/navigation** action, not an
  // instance edit. It used to be gated on `database.edit`, which locked
  // read-only roles out of the selector entirely -- a bug: being allowed to
  // browse an instance's keyspaces is `browser.view`.
  const canChangeDbIndex = canOnInstance(
    PermissionResource.Browser,
    PermissionAction.View,
  )

  // `undefined` = no index restriction; an array = allow-list (possibly empty).
  const permittedIndexes = allowedIndexes(PermissionResource.Browser)
  const hasPermittedIndex =
    permittedIndexes === undefined || permittedIndexes.length > 0
  const isIndexAllowed = (index: number) =>
    permittedIndexes === undefined || permittedIndexes.includes(index)

  // The server is the source of truth for *which* indexes exist. It sends an
  // explicit `dbIndexes` list derived from the live `databases` config (and
  // fixed to `[0]` for cluster mode). Older servers that do not send it fall
  // back to `0..databases-1`.
  const availableIndexes = useMemo(() => {
    const all =
      serverDbIndexes && serverDbIndexes.length
        ? [...serverDbIndexes].sort((a, b) => a - b)
        : Array.from({ length: Math.max(databases, 1) }, (_, index) => index)

    if (!permittedIndexes) {
      return all
    }
    const allowed = new Set(permittedIndexes)
    return all.filter((index) => allowed.has(index))
  }, [serverDbIndexes, databases, permittedIndexes])

  const dbIndexOptions = useMemo(
    () =>
      availableIndexes.map((index) => ({
        value: String(index),
        label: `db${index}`,
        inputDisplay: `db${index}`,
        dropdownDisplay: `db${index}`,
        'data-test-subj': `db-index-option-${index}`,
      })),
    [availableIndexes],
  )

  const hasMultipleIndexes = (serverDbIndexes?.length ?? databases) > 1

  const dbIndexTooltip = !canChangeDbIndex
    ? t('permissions.disabled.tooltip')
    : permittedIndexes
      ? t('permissions.allowedIndexes', {
          indexes: permittedIndexes.join(', '),
        })
      : t('instanceHeader.databaseIndex')

  const isRedisStack = server?.buildType === BuildType.RedisStack

  const goHome = () => {
    history.push(Pages.home)
  }

  const goToReturnUrl = () => {
    document.location = `${returnUrlBase}${returnUrl}`
  }

  const handleChangeDbIndex = (value: string) => {
    const nextIndex = Number(value)

    if (Number.isNaN(nextIndex) || db === nextIndex) return

    // The options are already filtered, but keep the guard: a stale value must
    // never be sent if it falls outside the caller's allow-list.
    if (!isIndexAllowed(nextIndex)) {
      dispatch(
        addMessageNotification({
          title: t('instanceHeader.databaseIndex'),
          message: t('permissions.indexNotAllowed', {
            indexes: (permittedIndexes ?? []).join(', '),
          }),
        }),
      )
      return
    }

    dispatch(
      checkDatabaseIndexAction(
        id,
        nextIndex,
        () => {
          dispatch(clearBrowserKeyListData())
          onChangeDbIndex?.(nextIndex)
          dispatch(resetKeyInfo())
          dispatch(setBrowserSelectedKey(null))

          sendEventTelemetry({
            event: TelemetryEvent.BROWSER_DATABASE_INDEX_CHANGED,
            eventData: {
              databaseId: id,
              prevIndex: db,
              nextIndex,
            },
          })
        },
        () => {},
      ),
    )
  }

  return (
    <InstanceHeaderContainer
      className={cx(styles.container)}
      style={{
        borderBottom: theme.components.sideBar.collapsed.borderRight,
      }}
      data-testid="instance-header"
      data-environment={environment}
      $isProductionEnv={isProductionEnv}
    >
      <Row
        responsive
        align="center"
        justify="between"
        style={{ height: '100%' }}
      >
        <FlexItem style={{ overflow: 'hidden' }} grow={false}>
          <div
            className={styles.breadcrumbsContainer}
            data-testid="breadcrumbs-container"
          >
            <div>
              <FeatureFlagComponent name={FeatureFlags.envDependent}>
                <RiTooltip
                  position="bottom"
                  content={
                    server?.buildType === BuildType.RedisStack
                      ? t('instanceHeader.editDatabase')
                      : t('instanceHeader.redisDatabases')
                  }
                >
                  <Link
                    color="subdued"
                    underline
                    variant="inline"
                    aria-label={
                      server?.buildType === BuildType.RedisStack
                        ? t('instanceHeader.editDatabase')
                        : t('instanceHeader.redisDatabases')
                    }
                    data-testid="my-redis-db-btn"
                    onClick={goHome}
                  >
                    {t('instanceHeader.databases')}
                  </Link>
                </RiTooltip>
              </FeatureFlagComponent>
            </div>
            <div style={{ flex: 1, overflow: 'hidden' }}>
              <div style={{ maxWidth: '100%' }}>
                <Row align="center">
                  <FeatureFlagComponent name={FeatureFlags.envDependent}>
                    <FlexItem>
                      <Text className={styles.divider}>/</Text>
                    </FlexItem>
                  </FeatureFlagComponent>
                  {returnUrlBase && returnUrl && (
                    <FeatureFlagComponent
                      name={FeatureFlags.envDependent}
                      otherwise={
                        <FlexItem
                          style={{ padding: '4px 24px 4px 0' }}
                          data-testid="return-to-sm-item"
                        >
                          <RiTooltip
                            position="bottom"
                            content={returnUrlTooltip || returnUrlLabel}
                          >
                            <Text
                              className={styles.breadCrumbLink}
                              aria-label={returnUrlTooltip || returnUrlLabel}
                              onClick={goToReturnUrl}
                              onKeyDown={goToReturnUrl}
                            >
                              &#60; {returnUrlLabel}
                            </Text>
                          </RiTooltip>
                        </FlexItem>
                      }
                    />
                  )}
                  <FlexItem grow style={{ overflow: 'hidden' }}>
                    {isRedisStack || !envDependentFeature?.flag ? (
                      <b className={styles.dbName}>{name}</b>
                    ) : (
                      <InstancesNavigationPopover
                        name={name}
                        closeSignal={closeNavSignal}
                        onOpenChange={(open) => {
                          // The cluster switcher and the DB-index dropdown must
                          // never be open at the same time (they overlap).
                          if (open) {
                            setIsDbIndexOpen(false)
                          }
                        }}
                      />
                    )}
                  </FlexItem>
                  <EnvironmentBadgeSlot data-testid="instance-header-environment">
                    <EnvironmentBadge environment={environment} />
                  </EnvironmentBadgeSlot>
                  {hasMultipleIndexes && (
                    <FlexItem style={{ paddingLeft: 12 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                        }}
                      >
                        <RiTooltip
                          position="bottom"
                          content={dbIndexTooltip}
                          disabled={isDbIndexOpen}
                        >
                          <div style={{ minWidth: 92 }}>
                            <RiSelect
                              valueRender={defaultValueRender}
                              value={String(db || 0)}
                              options={dbIndexOptions}
                              maxVisibleItems={8}
                              contentWidth="120px"
                              searchable={availableIndexes.length > 12}
                              open={isDbIndexOpen}
                              onOpenChange={(open) => {
                                setIsDbIndexOpen(open)
                                if (open) {
                                  setCloseNavSignal((signal) => signal + 1)
                                }
                              }}
                              onChange={handleChangeDbIndex}
                              disabled={
                                isDbIndexDisabled ||
                                instanceLoading ||
                                !canChangeDbIndex ||
                                !hasPermittedIndex ||
                                availableIndexes.length === 0
                              }
                              data-testid="change-index-select"
                            />
                          </div>
                        </RiTooltip>
                      </div>
                    </FlexItem>
                  )}
                  <FlexItem style={{ paddingLeft: 6 }}>
                    <RiTooltip
                      position="right"
                      anchorClassName={styles.tooltipAnchor}
                      className={styles.tooltip}
                      content={
                        <ShortInstanceInfo
                          info={{
                            name,
                            host,
                            port,
                            user: username,
                            connectionType,
                            version,
                            dbIndex: db,
                          }}
                          modules={modules}
                          databases={databases}
                        />
                      }
                    >
                      <RiIcon
                        className={styles.infoIcon}
                        type="InfoIcon"
                        size="l"
                        style={{ cursor: 'pointer' }}
                        data-testid="db-info-icon"
                      />
                    </RiTooltip>
                  </FlexItem>
                </Row>
              </div>
            </div>
          </div>
        </FlexItem>

        <FlexItem style={{ textAlign: 'center' }}>
          <DatabaseOverview />
        </FlexItem>

        <FlexItem>
          <Row align="center" justify="end">
            {isRedisToolsAvailable && (
              <FlexItem style={{ marginLeft: 12 }}>
                <RedisToolsTrigger />
              </FlexItem>
            )}

            <FlexItem style={{ marginLeft: 12 }}>
              <InsightsTrigger />
            </FlexItem>

            <UserProfile />
          </Row>
        </FlexItem>
      </Row>
    </InstanceHeaderContainer>
  )
}

export default InstanceHeader
