/**
 * Turn the stable request failure class into a user-facing phrase. Raw
 * exception text from a provider is never rendered or sent to the page.
 */
import { AccountGlyph, DisclosureGlyph, MetricGlyph, PeriodGlyph, StatusGlyph, UsageTip } from '../../assets/glyphs.tsx'
import { USAGE_WINDOWS } from '../../constants.ts'
import { CompactMeter, gaugeLabel, quotaSummary } from './CompactMeter.tsx'
import { CompactSpark } from './CompactSpark.tsx'
import { HoverDetails } from './HoverDetails.tsx'
import { copy, formatCount, formatTokens, meterDetailSegments, splitMetricUnit } from '../../lib/format.ts'
import { DshHoverCard, h } from '../../lib/react-env.ts'
import { balanceFieldLabel, balanceFieldValue, currentAccountError, visibleUsageMeters } from '../../lib/usage.ts'
import { accountModelsForWindow, accountUsageForWindow, partitionModelRows } from '../../stores/usage-aggregation.ts'
export function requestErrorText(t: any, error: any) {
	const code = typeof error?.code === 'string' ? error.code.trim().toUpperCase() : ''
	if (code === 'QUOTA') return t('requestErrorQuota')
	if (code === 'RATE_LIMIT' || code === 'RATE_LIMITED') return t('requestErrorRateLimit')
	if (code === 'AUTH' || code === 'INVALID_CREDENTIAL') return t('requestErrorAuth')
	if (code === 'MISSING_CREDENTIAL') return t('requestErrorMissing')
	return t('requestErrorUnknown')
}

/** Compose one account's inline tooltip from balance and sanitized request failures. */
export function accountErrorText(t: any, account: any, balance: any, error: any) {
	const lines = []
	if (balance !== undefined && balance.ok !== true) {
		lines.push(t('balanceUnavailable'))
	}
	if (error !== undefined) {
		lines.push(requestErrorText(t, error))
	}
	return lines.join('\n')
}

/**
 * One account: identity and status icon on the first line, quota meters on the
 * second, and today's usage with the sparkline on the third. Failure details
 * stay out of the layout and live in the icon's tooltip.
 */
export function CompactRow({ t, account, providerName, at, balance, id, collapsed, onToggle, window = 'today' }: any) {
	const activeWindow = USAGE_WINDOWS.includes(window) ? window : 'today'
	const usage = accountUsageForWindow(account, at, activeWindow)
	const inputValue = usage.input
	const outputValue = usage.output
	const tokensValue = usage.tokens
	const requestsValue = usage.requests
	const failuresValue = usage.failures
	const hasCache = usage.cacheRead > 0 || usage.cacheWrite > 0
	const modelRows = accountModelsForWindow(account, at, activeWindow)
	const { visible: visibleModelRows, rest: restModelRows } = partitionModelRows(modelRows)
	const restModelTokens = restModelRows.reduce((sum: any, entry: any) => sum + entry.tokens, 0)
	const restModelRequests = restModelRows.reduce((sum: any, entry: any) => sum + entry.requests, 0)
	const windowLabel = activeWindow === '7d' ? t('usageWindow7d') : activeWindow === 'all' ? t('usageWindowAll') : t('usageWindowToday')
	const rawMeters = balance === undefined ? [] : balance.meters
	const meters = visibleUsageMeters(balance, at)
	const quota = meters.length === 0 ? undefined : quotaSummary(t, meters)
	const prepaid = balance === undefined ? undefined : balance.fields.find((field: any) => field.key === 'balance' && field.value.length > 0)
	const fields = balance === undefined || meters.length > 0 || (balance.stale === true && rawMeters.length > 0)
		? []
		: balance.fields.slice(0, 3)
	const error = currentAccountError(account, balance, rawMeters, meters, at)
	const problem = accountErrorText(t, account, balance, error)
	// The trailing icon is always present and states whether this account
	// is usable: green check, amber when balance is unknown, red on the
	// last request error. The row-level rich card carries the details.
	const problemTone = error !== undefined ? 'error' : problem.length > 0 ? 'warn' : 'ok'
	const availabilityLabel = problem.length > 0 ? problem : t('accountAvailable')
	const tokensText = formatTokens(tokensValue)
	const inputText = formatTokens(inputValue)
	const outputText = formatTokens(outputValue)
	const requestsText = formatCount(requestsValue)
	const failuresText = formatCount(failuresValue)
	const metricLabels = activeWindow === '7d'
		? {
			tokens: copy(t('usageTokens7d'), { tokens: tokensText }),
			input: copy(t('usageTokensInput7d'), { tokens: inputText }),
			output: copy(t('usageTokensOutput7d'), { tokens: outputText }),
			requests: copy(t('usageRequests7d'), { requests: requestsText }),
			failures: copy(t('usageFailures7d'), { failures: failuresText }),
		}
		: activeWindow === 'all'
			? {
				tokens: copy(t('usageTokensAll'), { tokens: tokensText }),
				input: copy(t('usageTokensInputAll'), { tokens: inputText }),
				output: copy(t('usageTokensOutputAll'), { tokens: outputText }),
				requests: copy(t('usageRequestsAll'), { requests: requestsText }),
				failures: copy(t('usageFailuresAll'), { failures: failuresText }),
			}
			: {
				tokens: copy(t('usageTokens'), { tokens: tokensText }),
				input: copy(t('usageTokensInput'), { tokens: inputText }),
				output: copy(t('usageTokensOutput'), { tokens: outputText }),
				requests: copy(t('usageRequests'), { requests: requestsText }),
				failures: copy(t('usageFailures'), { failures: failuresText }),
			}
	const metric = (kind: any, value: any, label: any, zero: any, major: any) => {
		const parts = splitMetricUnit(value)
		return h('span', {
			key: kind,
			className: 'pu-metric',
			'data-kind': kind,
			'data-major': major ? '' : undefined,
			'data-zero': zero ? '' : undefined,
			role: 'img',
			'aria-label': label,
		},
		h('span', { className: 'pu-metricIcon' }, h(MetricGlyph, { kind })),
		h('span', { className: 'pu-metricValue' },
			h('span', { className: 'pu-metricNumber' }, parts.number),
			parts.unit === '' ? null : h('span', { className: 'pu-metricUnit' }, parts.unit)))
	}
	const detailRows = [
		...(prepaid === undefined ? [] : [[t('balanceChip'), prepaid.value]]),
		...meters.map((meter: any) => [gaugeLabel(t, meter), meterDetailSegments(t, meter)]),
		...(hasCache
			? [
				[t('detailsTokensToday'), formatCount(tokensValue)],
				[t('detailsUncachedInput'), formatCount(usage.uncachedInput)],
				...(usage.cacheRead > 0 ? [[t('detailsCacheRead'), formatCount(usage.cacheRead)]] : []),
				...(usage.cacheWrite > 0 ? [[t('detailsCacheWrite'), formatCount(usage.cacheWrite)]] : []),
				[t('detailsOutputToday'), formatCount(outputValue)],
				[t('detailsRequestsToday'), formatCount(requestsValue)],
				[t('detailsFailuresToday'), formatCount(failuresValue)],
			]
			: [
				[t('detailsTokensToday'), formatCount(tokensValue)],
				[t('detailsInputToday'), formatCount(inputValue)],
				[t('detailsOutputToday'), formatCount(outputValue)],
				[t('detailsRequestsToday'), formatCount(requestsValue)],
				[t('detailsFailuresToday'), formatCount(failuresValue)],
			]),
		...visibleModelRows.map((entry: any) => [
			entry.model,
			copy(t('detailsModelRow'), { tokens: formatTokens(entry.tokens), requests: formatCount(entry.requests) }),
		]),
		...(restModelRows.length === 0 ? [] : [[
			copy(t('detailsOtherModels'), { count: restModelRows.length }),
			copy(t('detailsModelRow'), { tokens: formatTokens(restModelTokens), requests: formatCount(restModelRequests) }),
		]]),
	]
	const row = h('li', { className: 'pu-row', 'data-collapsed': collapsed ? '' : undefined },
		h('div', { className: 'pu-rowHead' },
			h('button', {
				type: 'button',
				className: 'pu-rowToggle',
				'aria-expanded': !collapsed,
				'aria-controls': id,
				onClick: onToggle,
			},
			h('span', { className: 'pu-accountIcon' }, h(AccountGlyph)),
			h('span', { className: 'pu-rowLabel' }, account.label),
			h('span', { className: 'pu-rowChevron' }, h(DisclosureGlyph))),
			h('span', { className: 'pu-rowStatus' },
				prepaid === undefined ? null : h('span', { className: 'pu-balance' }, prepaid.value),
				h(UsageTip, { tone: problemTone, label: availabilityLabel }))),
		h('div', { id, className: 'pu-rowBody', hidden: collapsed },
			meters.length === 0
				? fields.length === 0 ? null : h('div', { className: 'pu-fields' },
					fields.map((field: any, index: any) => h('span', { key: field.key + ':' + index, className: 'pu-field' },
						h('span', { className: 'pu-fieldLabel' }, balanceFieldLabel(t, field.key)),
						h('span', { className: 'pu-fieldValue' }, balanceFieldValue(field.key, field.value)))))
				: h('div', { className: 'pu-quota', role: 'group', 'aria-label': copy(t('gaugeGroupLabel'), { account: account.label }) },
					h('span', { className: 'pu-quotaMeters' }, meters.map((meter: any) => h(CompactMeter, { key: meter.id, t, meter }))),
					quota === undefined ? null : h('span', { className: 'pu-quotaSummary', 'data-tone': quota.tone },
						h('span', { className: 'pu-quotaSummaryIcon' },
							quota.icon === 'warning' ? h(StatusGlyph, { tone: 'error' }) : h(PeriodGlyph, { kind: 'clock' })),
						quota.text)),
			h('div', { className: 'pu-usage' },
				h('div', { className: 'pu-usageLines' },
					h('div', { className: 'pu-line' },
						metric('tokens', tokensText, metricLabels.tokens, tokensValue === 0, true),
						h('span', { className: 'pu-flows' },
							metric('input', inputText, metricLabels.input, inputValue === 0, false),
							metric('output', outputText, metricLabels.output, outputValue === 0, false)),
						account.days !== null && typeof account.days === 'object' && Object.keys(account.days).length > 0 ? h(CompactSpark, { t, account, at }) : null),
					h('div', { className: 'pu-line' },
						metric('requests', requestsText, metricLabels.requests, requestsValue === 0, true),
						metric('failures', failuresText, metricLabels.failures, failuresValue === 0, false))))))
	return h(DshHoverCard, {
		grouped: true,
		side: 'start',
		gap: 16,
		openDelayMs: 220,
		surface: 'theme',
		anchor: row,
		content: h(HoverDetails, {
			title: account.label,
			caption: activeWindow === 'today' ? providerName : `${providerName} · ${windowLabel}`,
			status: availabilityLabel,
			tone: problemTone,
			rows: detailRows,
		}),
	})
}
