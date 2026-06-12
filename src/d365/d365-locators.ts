// src/d365/d365-locators.ts
// Stable CSS/XPath selector patterns for Microsoft Dynamics 365
// Derived from EasyRepro open-source selector research.
// All selectors use data-id, aria-label, or role — never mat-* dynamic IDs.

export const D365Selectors = {

  // ─── Ribbon (Command Bar) ─────────────────────────────────────────────────
  ribbonButton: (label: string) =>
    `[data-id="commandBarWrapper"] button[aria-label="${label}"]`,

  saveButton: '[data-id="edit-form-save"]',
  newButton: '[data-id="form-action-toolbar"] button[aria-label="New"]',
  deleteButton: '[data-id="form-action-toolbar"] button[aria-label="Delete"]',
  refreshButton: '[data-id="form-action-toolbar"] button[aria-label="Refresh"]',

  // ─── Form Fields ──────────────────────────────────────────────────────────
  textField: (fieldName: string) =>
    `[data-id="${fieldName}.fieldControl-text-box-text"]`,

  lookupField: (fieldName: string) =>
    `[data-id="${fieldName}.fieldControl-LookupResultsDropdown"]`,

  lookupInput: (fieldName: string) =>
    `[data-id="${fieldName}.fieldControl-text-box-text"]`,

  optionSetDropdown: (fieldName: string) =>
    `[data-id="${fieldName}.fieldControl-select-option-select"]`,

  checkboxField: (fieldName: string) =>
    `[data-id="${fieldName}.fieldControl-checkbox-container"] input[type="checkbox"]`,

  dateField: (fieldName: string) =>
    `[data-id="${fieldName}.fieldControl-date-time-input"]`,

  // ─── Form State ────────────────────────────────────────────────────────────
  unsavedChangesIndicator: '[data-id="form-header-unsaved-changes"]',
  formBusyIndicator: '[data-id="notificationWrapper"]',
  formErrorBanner: '[data-id="notificationBar"]',
  formTitle: '[data-id="form-header"] [data-id="header_title"]',

  // ─── Subgrid ───────────────────────────────────────────────────────────────
  subgridContainer: (subgridName: string) =>
    `[data-id="${subgridName}-pcf_grid_control_container"]`,

  subgridRow: (subgridName: string, rowIndex: number) =>
    `[data-id="${subgridName}-pcf_grid_control_container"] [row-index="${rowIndex}"]`,

  subgridAddButton: (subgridName: string) =>
    `[data-id="${subgridName}-addButton"]`,

  // ─── Navigation ────────────────────────────────────────────────────────────
  siteMapArea: (areaName: string) =>
    `[data-id="sitemap-${areaName}"]`,

  entityListViewRow: (rowIndex: number) =>
    `[data-id="entity_control-pcf_grid_control_container"] [row-index="${rowIndex}"]`,

  globalSearchInput: '[data-id="search-text-box-container"] input',
  globalSearchButton: '[data-id="search-text-box-container"] button[aria-label="Search"]',

  // ─── Lookup Dialog ─────────────────────────────────────────────────────────
  lookupDialogSearchInput: '[data-id="lookupDialogLookup-LookupResultsDropdown_textInputBox_with_filter_new"]',
  lookupDialogFirstResult: '[data-id="LookupResultsDropdown_listbox"] li:first-child',
  lookupDialogSelectButton: '[data-id="lookupDialogLookup_dialogSelectButton"]',

  // ─── Business Process Flow ─────────────────────────────────────────────────
  bpfStage: (stageLabel: string) =>
    `[data-id="processControl"] [aria-label="${stageLabel}"]`,
  bpfNextStageButton: '[data-id="processControl-nextStageButton"]',

} as const;
