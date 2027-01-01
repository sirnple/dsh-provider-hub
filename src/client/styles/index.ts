//#region stylesheet
export const CSS = `
.pa-section{max-width:760px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:12px}
.pa-head{display:flex;align-items:flex-start;gap:12px}
.pa-headText{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.pa-title{margin:0;color:var(--dsw-alias-label-primary);font-size:16px;font-weight:500;line-height:24px}
.pa-intro{margin:0;color:var(--dsw-alias-label-tertiary);font-size:14px;line-height:22px}
.pa-notice{margin:0;color:var(--dsw-alias-state-warn-label);font-size:12px;line-height:18px}
.pa-savedNotice{margin:0;color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px}
.pa-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.pa-routeError{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.pa-list{display:flex;flex-direction:column;gap:8px;margin:12px 0 0;padding:0;list-style:none}
.pa-card{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.pa-cardHead{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.pa-name{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}
.pa-chip{flex:none;padding:1px 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px}
.pa-dot{box-sizing:border-box;display:inline-block;flex:none;width:8px;height:8px;border-radius:50%}
.pa-dotOn{background:var(--dsw-alias-state-success-primary)}
.pa-dotOff{background:var(--dsw-alias-state-error-primary)}
.pa-badge{flex:none;padding:0 5px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-state-business-primary);font-size:11px;line-height:16px}
.pa-accountList{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.pa-account{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg)}
.pa-accountIdentity{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.pa-accountLabel{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.pa-ref{overflow:hidden;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px;text-overflow:ellipsis;white-space:nowrap}
.pa-rowActions{display:inline-flex;align-items:center;gap:4px;flex:none;margin-left:auto}
.pa-cardActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pa-btnPrimary,.pa-btnSecondary,.pa-btnDanger,.pa-btnLink{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);font:inherit;font-size:14px;line-height:22px;cursor:pointer}
.pa-btnPrimary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.pa-btnPrimary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.pa-btnSecondary{border:.5px solid var(--dsw-alias-border-l3);background:0 0;color:var(--dsw-alias-label-primary)}
.pa-btnSecondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid)}
.pa-btnDanger{background:0 0;color:var(--dsw-alias-state-error-primary)}
.pa-btnDanger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.pa-btnLink{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pa-btnLink:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.pa-btnPrimary:disabled,.pa-btnSecondary:disabled,.pa-btnDanger:disabled,.pa-btnLink:disabled{opacity:.4;cursor:default}
.pa-btnPrimary:focus-visible,.pa-btnSecondary:focus-visible,.pa-btnDanger:focus-visible,.pa-btnLink:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pa-btnSmall{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px}
.pa-field{display:flex;flex-direction:column;gap:6px}
.pa-label{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px}
.pa-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pa-input{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px}
select.pa-input{cursor:pointer;max-width:240px}
.pa-input:focus{border-color:var(--dsw-alias-state-business-primary);outline:none}
.pa-input::placeholder{color:var(--dsw-alias-label-dimmed)}
.pa-input:disabled{opacity:.6;cursor:default}
.pa-keyWrap{position:relative}
.pa-keyFilled{padding-right:40px}
.pa-keyToggle{position:absolute;inset:1px 1px 1px auto;display:inline-flex;align-items:center;justify-content:center;width:32px;padding:0;border:none;border-radius:var(--dsw-radius-md);background:0 0;color:var(--dsw-alias-label-secondary);cursor:pointer}
.pa-keyToggle:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.pa-keyToggle:disabled{opacity:.6;cursor:default}
.pa-keyToggle:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.pa-advanced{display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pa-disclosure{display:inline-flex;align-items:center;gap:6px;width:fit-content;padding:2px 4px;border:none;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer}
.pa-disclosure:hover{color:var(--dsw-alias-label-primary)}
.pa-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px}
.pa-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur)}
.pa-dialog{position:relative;z-index:1;box-sizing:border-box;display:flex;flex-direction:column;gap:16px;width:min(560px,calc(100vw - 32px));max-width:100%;max-height:calc(100dvh - 32px);overflow:hidden;border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent)}
.pa-dialog:focus{outline:none}
.pa-dialogContent{display:flex;flex-direction:column;gap:16px;min-height:0;min-width:0;overflow-y:auto;overscroll-behavior:contain}
.pa-dialogHead{display:flex;flex:none;align-items:center;justify-content:space-between;gap:8px;padding:22px 14px 0 24px}
.pa-dialogTitle{margin:0;min-width:0;color:var(--dsw-alias-label-primary);font-size:16px;font-weight:500;line-height:24px;overflow-wrap:anywhere}
.pa-close{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-secondary);cursor:pointer}
.pa-close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pa-close:disabled{opacity:.5;cursor:default}
.pa-dialogDesc{margin:0;padding:0 24px;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:22px;overflow-wrap:anywhere}
.pa-dialogBody{display:flex;flex-direction:column;gap:14px;min-width:0;padding:0 24px 4px}
.pa-dialogContent:last-child .pa-dialogBody{padding-bottom:24px}
.pa-dialogActions{display:flex;flex:none;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding:0 24px 24px}
.pa-tabs{display:inline-flex;align-self:flex-start;gap:4px;padding:2px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform)}
.pa-tab{padding:5px 10px;border:none;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.pa-tab[data-active=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.pa-tab:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.pa-candidateList{display:flex;flex-direction:column;gap:2px;max-height:240px;margin:0;padding:0;overflow-y:auto;list-style:none;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg)}
.pa-candidate{display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border:none;border-radius:var(--dsw-radius-md);background:0 0;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.pa-candidate:hover{background:var(--dsw-alias-interactive-bg-hover)}
.pa-candidate[data-active=true]{background:var(--dsw-alias-interactive-bg-active)}
.pa-candidateName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pa-candidateMeta{flex:none;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px}
.pa-modelList{display:flex;flex-direction:column;gap:4px;max-height:180px;margin:0;padding:8px 10px;overflow-y:auto;list-style:none;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}
.pa-modelRow{display:flex;align-items:baseline;gap:8px;min-width:0}
.pa-modelId{overflow:hidden;color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.pa-modelMeta{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.pa-emptyCard{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg)}
.pa-cardTitle{margin:0;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px}
.pa-failoverCard{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.pa-compactionCard{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.pa-compactionPercent{display:flex;align-items:center;gap:12px}
.pa-compactionPercent input{flex:1;min-width:0;accent-color:var(--dsw-alias-state-business-primary)}
.pa-compactionPercent output{min-width:46px;text-align:right;font-variant-numeric:tabular-nums;font-weight:500}
.pa-compactionNumberInput{display:flex;width:100%;min-width:0}
.pa-compactionNumberInput:has(input[aria-invalid=true]){border-color:var(--dsw-alias-state-error-primary)}
.pa-compactionOverrides{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform)}
.pa-compactionRows{display:flex;flex-direction:column;gap:12px}
.pa-compactionRow{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(120px,.75fr) auto;gap:10px;align-items:end;padding:8px 8px 8px 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg)}
.pa-compactionRow .pa-field{min-width:0}
.pa-compactionRowError{grid-column:1/-1;margin:0}
.pa-agentCompactionRow{grid-template-columns:minmax(0,1fr);align-items:stretch;gap:12px}
.pa-agentCompactionHead{display:flex;align-items:center;justify-content:space-between;gap:12px}
.pa-agentCompactionDetail{display:flex;flex-direction:column;gap:8px}
.pa-agentCompactionRow>.pa-hint,.pa-agentCompactionRow>.pa-error{margin:0}
.ph-details{display:flex;flex-direction:column;gap:6px;min-width:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;text-align:left;white-space:normal}
.ph-title{font-weight:600;overflow-wrap:anywhere}
.ph-caption{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ph-status{display:flex;align-items:flex-start;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.ph-statusText{min-width:0;overflow-wrap:anywhere;white-space:pre-line;text-wrap:balance}
.ph-dot{flex:none;width:6px;height:6px;margin-top:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}
.ph-status[data-tone='ok'] .ph-dot{background:var(--dsw-alias-state-success-primary)}
.ph-status[data-tone='ok']{color:var(--dsw-alias-state-success-primary)}
.ph-status[data-tone='warn'] .ph-dot{background:var(--dsw-alias-state-warn-primary)}
.ph-status[data-tone='error'] .ph-dot{background:var(--dsw-alias-state-error-primary)}
.ph-status[data-tone='error']{color:var(--dsw-alias-state-error-primary)}
.ph-description{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere;white-space:pre-line;text-wrap:pretty}
.ph-rows{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto);gap:4px 12px;margin:4px 0 0;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2);font-size:12px;line-height:18px}
.ph-rows dt{min-width:0;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;white-space:normal}
.ph-rows dd{min-width:0;max-width:100%;margin:0;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;text-align:right;overflow-wrap:anywhere;white-space:normal}
.ph-rowLine{display:block;white-space:normal;overflow-wrap:anywhere}
.pa-compactionErrors{display:flex;flex-direction:column;gap:4px}
.pa-compactionFooter{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pa-compactionMuted{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0}
@media(max-width:640px){.pa-compactionRow{grid-template-columns:1fr}}
.pa-switchRow{display:flex;align-items:center;justify-content:space-between;gap:12px}
.pa-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}
.pa-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary)}
.pa-switch:disabled{cursor:default;opacity:.5}
.pa-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pa-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform .12s ease}
.pa-switch[aria-checked=false] .pa-thumb{background:var(--dsw-alias-switch-thumb)}
.pa-switch[aria-checked=true] .pa-thumb{transform:translate(16px)}
.pa-codeChips{display:flex;flex-wrap:wrap;gap:4px}
.pa-code{padding:1px 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px}
.pa-importList{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;list-style:none}
.pa-importRow{display:flex;align-items:center;gap:8px;min-width:0}
.pa-check{display:flex;align-items:flex-start;gap:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;cursor:pointer}
.pa-check input{margin:3px 0 0;accent-color:var(--dsw-alias-brand-primary)}
.pa-testLine{display:flex;align-items:center;gap:6px;margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pa-testOk{color:var(--dsw-alias-state-success-primary)}
.pa-testError{color:var(--dsw-alias-state-error-primary)}
/* Usage is a section inside the built-in Session panel: it inherits the panel's width,
   radius, surface, shadow and hide/dock logic. Type and spacing follow the host's
   rows: 13px primary labels, 12px secondary metadata, 6px row inset, 16px status glyphs. */
.pu-panel{display:flex;flex-direction:column;min-width:0;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13)}
.pu-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;min-width:0;min-height:24px;padding:0 6px 2px}
.pu-windowSeg{display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px;min-width:0;max-width:100%;padding:2px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover,#e9ebef);flex:0 1 auto}
.pu-windowBtn{appearance:none;border:0;border-radius:var(--dsw-radius-xs);height:22px;padding:0 6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;font-weight:400;white-space:nowrap;cursor:pointer;flex:none}
.pu-windowBtn:hover:not([aria-pressed='true']){color:var(--dsw-alias-label-primary)}
.pu-windowBtn[aria-pressed='true']{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:var(--dsw-elevation-soft,0 1px 2px rgba(20,30,45,.12))}
.pu-windowBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
.pu-windowBtn:disabled{opacity:.4;cursor:default}
.pu-meta{display:inline-flex;align-items:center;gap:4px;margin:0;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px}
.pu-meta svg{display:block;flex:none;width:12px;height:12px}
.pu-actions{display:flex;align-items:center;gap:4px;min-width:0;margin-left:auto}
.pu-actions>span:last-of-type{display:flex;flex:none;min-width:0}
.pu-status{display:inline-flex;align-items:center;flex:none}
.pu-refresh{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;margin:0;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.pu-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.pu-refresh:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.pu-refresh:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.pu-refresh:disabled{opacity:.4;cursor:default}
.pu-refresh svg{flex:none;width:14px;height:14px}
.pu-refresh[data-busy] svg{animation:pu-spin .9s linear infinite}
@keyframes pu-spin{to{transform:rotate(360deg)}}
.pu-statusIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-state-error-primary);cursor:default;outline:0}
.pu-statusIcon svg{display:block;width:16px;height:16px}
.pu-statusIcon[data-tone='warn']{color:var(--dsw-alias-state-warn-label)}
.pu-statusIcon[data-tone='ok']{color:var(--dsw-alias-state-success-primary)}
.pu-statusIcon[data-tone='info']{color:var(--dsw-alias-label-tertiary)}
.pu-statusIcon:hover[data-tone='info']{color:var(--dsw-alias-label-secondary)}
.pu-statusIcon:hover{opacity:.82}
.pu-statusIcon:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.pu-list{display:flex;flex-direction:column;gap:4px;min-width:0}
.pu-block{display:flex;flex-direction:column;min-width:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform)}
.pu-blockHead{display:flex;align-items:center;gap:8px;min-width:0;min-height:36px;padding:0 6px}
.pu-blockToggle{display:inline-flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.pu-blockToggle:focus-visible,.pu-rowToggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.pu-blockChevron,.pu-rowChevron{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:14px;color:var(--dsw-alias-label-tertiary)}
.pu-blockChevron{margin-left:auto}
.pu-blockChevron svg,.pu-rowChevron svg{display:block;flex:none;width:14px;height:14px;transition:transform .15s ease}
.pu-blockToggle:hover .pu-blockChevron,.pu-rowToggle:hover .pu-rowChevron{color:var(--dsw-alias-label-secondary)}
.pu-blockToggle[aria-expanded='false'] .pu-blockChevron svg,.pu-rowToggle[aria-expanded='false'] .pu-rowChevron svg{transform:rotate(-90deg)}
.pu-providerBody[hidden],.pu-rowBody[hidden]{display:none}
.pu-providerMark{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;box-sizing:border-box;overflow:hidden;border-radius:4px;background:color-mix(in srgb,var(--pu-mark-color,#64748b) 16%,transparent);color:color-mix(in srgb,var(--pu-mark-color,#64748b) 70%,var(--dsw-alias-label-primary));font-size:8px;font-weight:700;line-height:1;letter-spacing:0}
.pu-providerMark[data-logo]{padding:1px;background:#fff;color:#111;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.08)}
.pu-providerMark[data-logo] > svg{display:block;width:100%;height:100%}
.pu-providerMark[data-logo='xai']{padding:1px;background:#050505;box-shadow:none}
.pu-providerMark[data-logo='groq']{padding:0;background:#f43e01;box-shadow:none}
.pu-providerMark[data-logo='workbuddy'],.pu-providerMark[data-logo='codebuddy'],.pu-providerMark[data-logo='zai'],.pu-providerMark[data-logo='zai-coding-cn'],.pu-providerMark[data-logo='amp']{padding:0;background:transparent;box-shadow:none}
.pu-blockName{flex:0 1 auto;min-width:0;overflow:hidden;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);font-weight:600;line-height:20px;text-overflow:ellipsis;white-space:nowrap}
.pu-blockHead > .pu-statusIcon{flex:none;margin-left:auto}
.pu-rows{display:flex;flex-direction:column;gap:0;min-width:0;margin:0;padding:0 8px 6px 6px;list-style:none}
.pu-rows>span{margin-left:-6px;margin-right:-8px}
.pu-row{position:relative;display:flex;flex-direction:column;gap:3px;min-width:0;padding:4px 8px 6px 6px}
.pu-rows>span + span>.pu-row{padding-top:8px}
.pu-rows>span + span>.pu-row::before{content:'';position:absolute;top:0;left:6px;right:8px;height:.5px;background:var(--dsw-alias-border-l1)}
.pu-rowHead{display:flex;align-items:center;gap:6px;min-width:0;min-height:20px}
.pu-rowToggle{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;max-width:100%;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.pu-rowChevron{margin-left:1px}
.pu-rowBody{display:flex;flex-direction:column;gap:3px;min-width:0}
.pu-accountIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;margin-right:2px;color:var(--dsw-alias-label-tertiary)}
.pu-accountIcon svg{display:block;width:16px;height:16px}
.pu-rowLabel{flex:0 1 auto;min-width:0;overflow:hidden;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);text-overflow:ellipsis;white-space:nowrap}
.pu-rowStatus{display:inline-flex;align-items:center;gap:6px;flex:none;min-width:0;margin-left:auto}
.pu-balance{color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap}
.pu-fields{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 12px;min-width:0;margin-left:24px}
.pu-field{display:inline-flex;align-items:baseline;gap:4px;min-width:0}
.pu-fieldLabel{flex:none;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px;white-space:nowrap}
.pu-fieldValue{min-width:0;overflow:hidden;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:18px;font-variant-numeric:tabular-nums;text-overflow:ellipsis;white-space:nowrap}
.pu-quota{display:flex;align-items:center;gap:8px;min-width:0;margin-left:24px}
.pu-quotaMeters{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;max-width:196px}
.pu-meter{display:inline-flex;align-items:center;gap:4px;flex:1 1 0;min-width:0}
.pu-meterTag{display:inline-flex;align-items:center;justify-content:center;flex:none;width:12px;height:12px;color:var(--dsw-alias-label-tertiary)}
.pu-meterTag svg{display:block;flex:none;width:12px;height:12px}
.pu-track{display:block;flex:1 1 20px;min-width:16px;height:4px;overflow:hidden;border-radius:999px;background:var(--dsw-alias-border-l2)}
.pu-fill{display:block;height:100%;border-radius:inherit;transition:width .2s ease}
.pu-quotaSummary{display:inline-flex;align-items:center;gap:3px;flex:none;margin-left:auto;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px;white-space:nowrap}
.pu-quotaSummary[data-tone='danger']{color:var(--dsw-alias-state-error-primary)}
.pu-quotaSummaryIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:12px;height:12px}
.pu-quotaSummaryIcon svg{display:block;width:12px;height:12px}
.pu-usage{display:flex;align-items:stretch;gap:0;min-width:0;margin-left:24px}
.pu-usageLines{display:flex;flex-direction:column;gap:3px;flex:1 1 auto;min-width:0}
.pu-line{display:flex;align-items:center;min-width:0;width:100%;white-space:nowrap}
.pu-flows{display:inline-flex;align-items:center;gap:6px;margin-left:8px}
.pu-metric{display:inline-flex;align-items:center;gap:3px;flex:none;min-width:0}
.pu-line > .pu-metric + .pu-metric{margin-left:12px}
.pu-line > .pu-metric[data-kind='failures']{margin-left:auto}
.pu-metricIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:14px;color:var(--dsw-alias-label-tertiary)}
.pu-metricIcon svg{display:block;width:14px;height:14px}
.pu-metricValue{color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);font-weight:500;line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap}
.pu-metric[data-major] .pu-metricValue{font-weight:600}
.pu-metricNumber{font-weight:inherit}
.pu-metricUnit{font-weight:500}
.pu-metric[data-major] .pu-metricIcon{color:var(--dsw-alias-label-secondary)}
.pu-metric[data-zero] .pu-metricValue{color:var(--dsw-alias-label-tertiary);font-weight:400}
.pu-metric[data-zero] .pu-metricUnit{font-weight:400}
.pu-metric[data-major][data-zero] .pu-metricIcon{color:var(--dsw-alias-label-tertiary)}
.pu-spark{display:block;flex:none;align-self:center;width:40px;height:16px;margin-left:auto}
.pu-sparkBar{fill:var(--dsw-alias-state-business-primary)}
.pu-sparkEmpty{fill:var(--dsw-alias-border-l2)}
.pu-state{display:flex;align-items:center;gap:6px;min-width:0;padding:4px 6px}
.pu-stateText{min-width:0;overflow:hidden;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.pu-state > .pu-refresh{margin-left:auto}
.pu-empty{margin:0;padding:4px 6px;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px}
@media (prefers-reduced-motion:reduce){.pa-thumb{transition:none}.pu-fill{transition:none}.pu-refresh[data-busy] svg{animation:none}}
.pa-grokDetail{display:flex;flex-direction:column;gap:4px;min-width:0;max-width:100%}
.pa-grokStatus{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pa-accountUsage{display:flex;flex-direction:column;gap:2px;min-width:0;max-width:100%}
.pa-usageMeters{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-width:0}
.pa-usageMeters .pu-track{width:88px}
.pa-usageText{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pa-usageWarn{color:var(--dsw-alias-label-warning);font-size:12px;line-height:18px}
.pa-grokCode{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;min-width:0}
.pa-grokCodeValue{padding:2px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code);font-size:15px;letter-spacing:1px}
.pa-switcher{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;min-width:0}
.pa-switcherLabel,.pa-switcherHint{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.pa-switcherButtons{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.pa-switchBtn{max-width:220px;overflow:hidden;padding:2px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.pa-switchBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.pa-switchActive{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.pa-switchBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.pa-switchBtn:disabled{cursor:default;opacity:.6}
.pa-routeRepair{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.pa-section{max-width:840px;gap:14px}
.ps-top{display:flex;align-items:center;justify-content:space-between;gap:20px}
.ps-title{margin:0;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-.02em;color:var(--dsw-alias-label-primary)}
.ps-add{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;gap:6px;height:34px;padding:0 14px;border:0;border-radius:9px;background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,#fff);font:inherit;font-size:13px;font-weight:550;line-height:1;white-space:nowrap;text-decoration:none;cursor:pointer}
.ps-add:hover:not(:disabled){filter:brightness(1.08)}
.ps-add:disabled{opacity:.45;cursor:default}
.ps-surface{border:1px solid var(--dsw-alias-border-l2,#e3e6eb);border-radius:14px;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1));box-shadow:0 1px 2px rgba(20,30,45,.035);overflow:hidden}
.ps-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:7px 14px}
.ps-seg{display:inline-flex;gap:2px;padding:3px;border-radius:9px;background:var(--dsw-alias-bg-module-platform,#eef0f3)}
.ps-seg button{border:0;background:transparent;border-radius:7px;height:28px;padding:0 13px;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;font-weight:550;cursor:pointer}
.ps-seg button[aria-selected=true]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(20,30,45,.1)}
.ps-count{font-size:12px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ps-label{padding:7px 14px 1px;color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:650;letter-spacing:.04em}
.ps-rows{padding:0 14px}
.ps-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px;min-height:58px;min-width:0;padding:8px 0}
.ps-row+.ps-row{border-top:1px solid var(--dsw-alias-border-l2,#eef0f3)}
.ps-accountRow{flex-direction:column;align-items:stretch;gap:8px;min-width:0}
.ps-provider+.ps-provider{border-top:1px solid var(--dsw-alias-border-l2,#eef0f3)}
.ps-providerHead{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:38px;padding:2px 0}
.ps-accounts{display:flex;flex-direction:column;margin:0 0 4px 8px;padding-left:12px;border-left:1px solid var(--dsw-alias-border-l2,#e8ebef)}
.ps-provider .ps-accountRow{display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;min-height:30px;padding:0}
.ps-accountIdentity{display:flex;align-items:center;gap:7px;min-width:0;max-width:100%;flex:1 1 180px;flex-wrap:wrap}
.ps-accountName{max-width:100%;font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ps-accountsDialog{display:flex;flex-direction:column;min-width:0}
.ps-accountsDialog .ps-accountRow{display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;min-height:40px;min-width:0;padding:8px 0}
.ps-accountsDialog .ps-accountRow+.ps-accountRow{border-top:1px solid var(--dsw-alias-border-l2,#eef0f3)}
.ps-identity{display:flex;align-items:center;gap:8px;min-width:0;max-width:100%;flex:1 1 200px;flex-wrap:wrap}
.ps-name{max-width:100%;font-size:14px;font-weight:570;letter-spacing:-.005em;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ps-tag{flex:none;font-size:10px;line-height:19px;font-weight:600;border-radius:5px;padding:0 6px;background:var(--dsw-alias-bg-module-platform,#f0f2f5);color:var(--dsw-alias-label-tertiary)}
.ps-ok{background:var(--dsw-alias-state-success-bg,#eaf6ef);color:var(--dsw-alias-state-success-primary,#24734a)}
.ps-rowActions{display:flex;align-items:center;gap:4px 8px;flex:0 1 auto;flex-wrap:wrap;max-width:100%;margin-left:auto}
.ps-textBtn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:7px;height:28px;padding:0 8px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.ps-textBtn.danger{color:var(--dsw-alias-state-error-primary)}
.ps-textBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,#f2f4f7);color:var(--dsw-alias-label-primary)}
.ps-textBtn.accent{color:var(--dsw-alias-state-business-primary,#245dba);font-weight:560}
.ps-textBtn:disabled{opacity:.4;cursor:default}
.ps-advanced{margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px}
.ps-advanced>summary{cursor:pointer;padding:4px 0;user-select:none;color:var(--dsw-alias-label-tertiary)}
.ps-advanced[open]>summary{margin-bottom:10px}
.ps-empty{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0 18px;color:var(--dsw-alias-label-tertiary);font-size:13px}
@media(max-width:520px){.ps-title{font-size:24px}.ps-toolbar{align-items:flex-start;flex-direction:column;gap:10px}.ps-row{gap:8px}.ps-rowActions{gap:2px}}
.pah-addBlock{display:flex;flex-direction:column;gap:12px;margin-top:12px}
.pah-addTrigger{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:44px;padding:0 14px;border:1px dashed var(--dsw-alias-border-l3,#d1d5db);border-radius:var(--dsw-radius-xl,14px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;font-weight:450;cursor:pointer}
.pah-addTrigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pah-addTrigger:disabled{opacity:.4;cursor:not-allowed}
.pah-addTrigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pah-addCard{box-sizing:border-box;display:flex;flex-direction:column;gap:14px;min-width:0;padding:14px 16px;border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-alias-bg-module-platform,#f3f4f6);color:var(--dsw-alias-label-primary);overflow:clip}
.pah-addCard:focus{outline:none}
.pah-addModes{display:flex;flex-direction:column;align-items:flex-start;gap:8px}
.pah-seg{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:4px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover,#e9ebef)}
.pah-segButton{height:28px;padding:0 16px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;transition:color 120ms ease}
.pah-segButton[aria-selected=true]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-soft,0 1px 3px rgba(20,30,45,.12))}
.pah-segButton:hover:not(:disabled):not([aria-selected=true]){color:var(--dsw-alias-label-primary)}
.pah-segButton:disabled{opacity:.4;cursor:default}
.pah-segButton:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.pah-addHint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}
.pah-addPanel{display:flex;flex-direction:column;gap:14px;min-width:0}
.pah-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px 16px;align-items:start}
.pah-envEditor{display:flex;flex-direction:column;gap:8px;min-width:0}
.pah-envRow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.pah-envRow input.pa-input{flex:1 1 120px;width:auto;max-width:100%;min-width:0;box-sizing:border-box}
.pah-envRow [data-env-key]{flex:0 1 140px}
.pah-envRow .ps-textBtn{flex:0 0 auto}
.pah-envEditor>.pah-outlineButton{align-self:flex-start;max-width:100%}
.pah-span2{grid-column:1/-1;min-width:0}
.pah-fieldsStack,.pah-modelsBlock{display:flex;flex-direction:column;gap:12px;min-width:0}
.pah-modelsHeading{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.pah-inlineActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pah-addCard .pa-field{min-width:0;gap:6px}
.pah-addCard .pa-label{font-size:12px;line-height:18px;font-weight:500}
.pah-addCard select.pa-input{width:100%;max-width:none;appearance:none;padding-right:32px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 12px center;background-size:12px 12px}
.pah-addCard textarea.pa-input{height:auto;min-height:92px;padding:8px 10px;line-height:22px;resize:vertical}
.pah-addCard .pa-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.pah-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:14px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pah-sectionTitle{margin:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;font-weight:500}
.pah-sectionSub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pah-outlineButton{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;font-weight:500;white-space:nowrap;cursor:pointer}
.pah-outlineButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pah-outlineButton:disabled{opacity:.4;cursor:not-allowed}
.pah-outlineButton:focus-visible,.pah-addCard .pa-btnPrimary:focus-visible,.pah-addCard .pa-btnSecondary:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pah-addCard .pa-btnPrimary{min-width:112px;height:36px}
.pah-editorFooter{display:flex;justify-content:flex-end;gap:8px;padding-top:14px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pah-editorFooter .pa-btnSecondary,.pah-editorFooter .pa-btnPrimary{min-width:84px;height:36px;padding:0 16px}
.pah-details{display:flex;flex-direction:column;gap:12px;min-width:0}
.pah-details>summary{display:flex;align-items:center;gap:6px;width:fit-content;padding:2px 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-weight:500;cursor:pointer;list-style:none;user-select:none}
.pah-details>summary::-webkit-details-marker{display:none}
.pah-details>summary::before{content:'';width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);transition:transform 120ms ease}
.pah-details[open]>summary::before{transform:rotate(45deg)}
.pah-details>summary:hover{color:var(--dsw-alias-label-primary)}
.pah-oauthBox{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}
.pah-agentSection{display:flex;flex-direction:column;gap:10px;min-width:0;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l2,#e3e6eb)}
.pah-agentSection>.ps-identity,.pah-agentSection [data-external-agent-add]>.ps-identity,.pah-agentSection [data-builtin-agent-add]>.ps-identity{flex:none}
.pah-modelEditor{display:flex;flex-direction:column;gap:8px;min-width:0}
.pah-modelToolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.pah-modelToolbar .ps-textBtn{height:26px;padding:0 7px}
.pah-modelSearch{flex:1 1 150px;width:auto;min-width:0;height:28px;padding:0 8px;font-size:12px;line-height:18px}
.pah-modelList{display:flex;flex-direction:column;gap:0;margin:0;padding:0;list-style:none;max-height:220px;overflow-y:auto;overflow-x:hidden;border:.5px solid var(--dsw-alias-border-l2,#e3e6eb);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1,#fff);box-sizing:border-box}
.pah-modelRow{display:flex;align-items:center;gap:8px;box-sizing:border-box;min-height:34px;padding:4px 8px;min-width:0;border-bottom:.5px solid var(--dsw-alias-border-l2,#e3e6eb)}
.pah-modelRow:last-child{border-bottom:0}
.pah-modelCheck{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;cursor:pointer;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
.pah-modelCheck input{flex:none;width:14px;height:14px;margin:0;accent-color:var(--dsw-alias-state-business-primary,#245dba)}
.pah-modelId{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.pah-modelName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.pah-modelMeta{display:inline-flex;align-items:center;gap:4px;flex:none;min-width:0}
.pah-modelReasoning{flex:0 1 auto;width:auto;max-width:132px;min-width:0;height:24px;padding:0 6px;font-size:11px;line-height:18px;text-overflow:ellipsis}
.pah-modelTag{display:inline-flex;align-items:center;flex:none;padding:0 5px;height:18px;border:.5px solid var(--dsw-alias-border-l2,#e3e6eb);border-radius:999px;color:var(--dsw-alias-label-secondary);font-size:10px;line-height:17px;font-variant-numeric:tabular-nums;white-space:nowrap}
.pah-modelRemove{flex:none;width:24px;height:24px;min-width:24px;padding:0;font-size:15px;line-height:1}
.pah-modelEmpty{margin:0}
.pah-modelNoMatch{margin:0;padding:4px 2px 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pah-modelAddRow{display:flex;align-items:center;gap:8px;min-width:0}
.pah-modelAddRow .pa-input{flex:1 1 auto;width:auto;min-width:0;height:32px;padding:0 10px;font-size:12px;line-height:18px}
.pah-modelAddRow .pah-outlineButton{flex:none;height:32px}
.pah-editFooter{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;flex-wrap:wrap}
.pah-editFooterActions{display:flex;align-items:center;gap:8px;margin-left:auto}
.pah-clientPanel{display:flex;flex-direction:column;gap:5px;min-width:0;padding:0 0 12px;border-bottom:1px solid var(--dsw-alias-border-l2,#eef0f3);box-sizing:border-box}
.pah-clientPanelCompact{padding:8px 0;border-top:.5px solid var(--dsw-alias-border-l2,#eef0f3);border-bottom:.5px solid var(--dsw-alias-border-l2,#eef0f3)}
.pah-clientHead{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
.pah-clientStatusRow{display:flex;align-items:center;gap:6px;flex:1 1 180px;flex-wrap:wrap;min-width:0;max-width:100%}
.pah-clientLabel{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;font-weight:500;white-space:nowrap}
.pah-clientPath{margin:0;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;line-height:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:all}
.pah-clientHint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pah-clientConfirm{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;padding-top:4px}
.pah-clientConfirmInfo{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pah-clientConfirmInfo code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;user-select:all}
.pah-clientActions{display:flex;align-items:center;gap:4px;flex-wrap:wrap;flex:0 1 auto;max-width:100%}
.pah-loginBox{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%}
.pah-loginCodeRow{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0;padding:10px 12px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-module-platform,#f3f4f6)}
.pah-loginCode{font-size:18px;font-weight:600;letter-spacing:.08em;user-select:all;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.pah-loginCmd{padding:8px 10px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-module-platform,#f3f4f6);user-select:all;overflow-wrap:anywhere;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.pah-loginFooter{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;min-width:0}
.pah-loginFallback{display:inline-flex;align-items:center;height:28px;padding:0 8px;border-radius:7px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;text-decoration:none;white-space:nowrap}
.pah-loginFallback:hover{background:var(--dsw-alias-interactive-bg-hover-solid,#f2f4f7);color:var(--dsw-alias-label-primary)}
.pah-clientJob{display:flex;flex-direction:column;gap:5px;min-width:0;padding-top:4px}
.pah-clientJobHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.pah-clientJobTitle{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-weight:500}
.pah-clientProgress{height:4px;width:100%;overflow:hidden;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#e8ebef)}
.pah-clientProgressBar{height:100%;border-radius:inherit;background:var(--dsw-alias-state-business-primary,#245dba);transition:width 160ms ease}
.pah-clientLogs{min-width:0}
.pah-clientLogs>summary{cursor:pointer;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;user-select:none}
.pah-clientLogs pre{margin:4px 0 0;padding:6px 8px;max-height:140px;overflow:auto;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2,#f7f8fa);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;line-height:16px;white-space:pre-wrap;overflow-wrap:anywhere}
.pah-clientSuccess{margin:0;color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pah-clientError{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pah-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
@media(max-width:640px){.pah-grid{grid-template-columns:minmax(0,1fr)}.pah-span2{grid-column:auto}.pah-seg{max-width:100%}.pah-segButton{padding:0 12px}}
.pu-gaugeFillOk{background:var(--dsw-alias-state-success-primary)}
.pu-gaugeFillWarn{background:var(--dsw-alias-state-warn-label)}
.pu-gaugeFillDanger{background:var(--dsw-alias-state-error-primary)}
`
export const CSS_TAG_ID = '@sirnple/dsh-provider-hub/client.css'

/**
 * Inject the single tagged <style> element into the current document. Calling
 * it more than once reuses the tag found by its `data-plugin-css` attribute,
 * so every settings/usage mount shares one stylesheet. No-op outside a DOM
 * (react-dom/server smoke tests).
 */
export function ensureStyles(): void {
	if (typeof document === 'undefined' || document.head === null) return
	const selector = 'style[data-plugin-css=' + JSON.stringify(CSS_TAG_ID) + ']'
	const tag = (document.querySelector(selector) ?? document.createElement('style')) as HTMLStyleElement
	tag.dataset.plugin = '@sirnple/dsh-provider-hub'
	tag.dataset.pluginCss = CSS_TAG_ID
	tag.textContent = CSS
	if (!tag.isConnected) document.head.appendChild(tag)
}
//#endregion
