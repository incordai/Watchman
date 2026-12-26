//! Reactive state & real `inmem` HTTP actions for Settings › Profile (`ProfilePage.tsx`):
//! - **About** (`GET/POST /memory/user/profile`, live mic/note "Tell me about yourself")
//! - **People** (`GET /memory/dna/snapshot`, `PATCH/PUT /memory/dna/entry/...`, live WhatsApp/Email/X sync)
//! - **Payments** (`GET/PUT/POST/DELETE /memory/privacy/crypto*` + local Payment Cards/Links via `/memory/privacy/vault`)
//! - **Privacy** (`GET /memory/privacy/ai-view`, `PUT /memory/privacy/settings`, `POST/DELETE /memory/privacy/vault*`,
//!   `POST /memory/privacy/tokenize` & `POST /memory/privacy/detokenize` local-only restoration)

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    CryptoStateRecord, DnaRelationshipRecord, PrivacyAiViewRecord, UserProfileRecord,
    UserProfileResponse, UserProfileStatus, crypto_chain_spec, detokenize_local_typed,
    fetch_crypto_state, fetch_dna_relationships, fetch_privacy_ai_view, fetch_user_profile_typed,
    parse_interests_csv, prepare_crypto_payment, remove_crypto_wallet, remove_privacy_vault_item,
    save_crypto_wallet, save_privacy_vault_item, save_user_profile_typed, summarize_about_you_note,
    sync_people_contacts_live, tokenize_for_cloud_typed, update_crypto_config,
    update_crypto_request_status, update_dna_relationship_identity,
    update_dna_relationship_relation, update_privacy_policy, validate_user_profile,
    vault_category_spec, write_relationship_aliases,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ProfileTab {
    #[default]
    About,
    People,
    Payments,
    Privacy,
}

impl ProfileTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::About => "about",
            Self::People => "people",
            Self::Payments => "payments",
            Self::Privacy => "privacy",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "people" => Self::People,
            "payments" => Self::Payments,
            "privacy" => Self::Privacy,
            _ => Self::About,
        }
    }
}

pub struct ProfilePageState {
    pub tab: ProfileTab,
    pub loaded: bool,
    pub loading: bool,

    // 1. About You (Assistant Database Profile)
    pub profile_status: UserProfileStatus,
    pub saved_line: String,
    pub tokenized_line: Option<String>,
    pub privacy_protected: Option<bool>,
    pub name_input: TextEdit,
    pub place_input: TextEdit,
    pub country_input: TextEdit,
    pub dob_input: TextEdit,
    pub job_input: TextEdit,
    pub interests_input: TextEdit,
    pub reveal_profile: bool,
    pub about_saving: bool,
    pub about_saved_ok: bool,
    pub about_error: Option<String>,
    // "Tell me about yourself" modal
    pub tell_modal_open: bool,
    pub tell_note_input: TextEdit,
    pub tell_recording: bool,
    pub tell_summarizing: bool,
    pub tell_notice: Option<String>,

    // 2. People (DNA Contacts from WhatsApp / Email / X / Chat + Relationship)
    pub people: Vec<DnaRelationshipRecord>,
    pub people_loaded: bool,
    pub people_syncing: bool,
    pub people_show_all: bool,
    pub people_search: TextEdit,
    pub people_busy_id: Option<String>,
    pub people_editing_id: Option<String>,
    pub people_draft_name: TextEdit,
    pub people_draft_aliases: TextEdit,
    pub people_open_relation_dd: Option<String>,
    pub people_relation_search: TextEdit,

    // 3. Payments (Web3 Crypto + Saved Payment Cards & Links)
    pub crypto: Option<CryptoStateRecord>,
    pub crypto_busy: bool,
    pub crypto_error: Option<String>,
    pub crypto_notice: Option<String>,
    pub wc_project_id_input: TextEdit,
    pub wallet_label_input: TextEdit,
    pub wallet_address_input: TextEdit,
    pub wallet_app: String,
    pub wallet_app_dd_open: bool,
    pub wallet_chains: Vec<String>,
    // Test prepare tx
    pub show_test_prepare: bool,
    pub test_chain: String,
    pub test_chain_dd_open: bool,
    pub test_asset: String,
    pub test_asset_dd_open: bool,
    pub test_to_input: TextEdit,
    pub test_amount_input: TextEdit,
    pub test_reason_input: TextEdit,
    pub qr_request_id: Option<String>,
    // Quick Payment Card / Link form in Payments tab (writes to real local Privacy Vault)
    pub card_kind: String, // "payment_card" | "payment_link"
    pub card_label_input: TextEdit,
    pub card_value_input: TextEdit,
    pub card_token_input: TextEdit,
    pub card_require_approval: bool,

    // 4. Privacy Shield & Personal Vault
    pub privacy: Option<PrivacyAiViewRecord>,
    pub privacy_busy: bool,
    pub privacy_error: Option<String>,
    pub sample_input: TextEdit,
    pub sample_masked: Option<String>,
    pub sample_tokens: Vec<String>,
    pub sample_restored: Option<String>,
    // Full Personal Vault add form
    pub vault_category: String,
    pub vault_category_dd_open: bool,
    pub vault_label_input: TextEdit,
    pub vault_value_input: TextEdit,
    pub vault_token_input: TextEdit,
    pub vault_require_approval: bool,
}

impl Default for ProfilePageState {
    fn default() -> Self {
        Self {
            tab: ProfileTab::About,
            loaded: false,
            loading: false,

            profile_status: UserProfileStatus::None,
            saved_line: String::new(),
            tokenized_line: None,
            privacy_protected: None,
            name_input: TextEdit::default(),
            place_input: TextEdit::default(),
            country_input: TextEdit::default(),
            dob_input: TextEdit::default(),
            job_input: TextEdit::default(),
            interests_input: TextEdit::default(),
            reveal_profile: false,
            about_saving: false,
            about_saved_ok: false,
            about_error: None,
            tell_modal_open: false,
            tell_note_input: TextEdit::default(),
            tell_recording: false,
            tell_summarizing: false,
            tell_notice: None,

            people: Vec::new(),
            people_loaded: false,
            people_syncing: false,
            people_show_all: false,
            people_search: TextEdit::default(),
            people_busy_id: None,
            people_editing_id: None,
            people_draft_name: TextEdit::default(),
            people_draft_aliases: TextEdit::default(),
            people_open_relation_dd: None,
            people_relation_search: TextEdit::default(),

            crypto: None,
            crypto_busy: false,
            crypto_error: None,
            crypto_notice: None,
            wc_project_id_input: TextEdit::default(),
            wallet_label_input: TextEdit::default(),
            wallet_address_input: TextEdit::default(),
            wallet_app: "trust".into(),
            wallet_app_dd_open: false,
            wallet_chains: vec![
                "bnb".into(),
                "eth".into(),
                "polygon".into(),
                "base".into(),
            ],
            show_test_prepare: false,
            test_chain: "bnb".into(),
            test_chain_dd_open: false,
            test_asset: "BNB".into(),
            test_asset_dd_open: false,
            test_to_input: TextEdit::default(),
            test_amount_input: TextEdit::new("0.001"),
            test_reason_input: TextEdit::new("Test mobile wallet approval"),
            qr_request_id: None,
            card_kind: "payment_card".into(),
            card_label_input: TextEdit::default(),
            card_value_input: TextEdit::default(),
            card_token_input: TextEdit::default(),
            card_require_approval: true,

            privacy: None,
            privacy_busy: false,
            privacy_error: None,
            sample_input: TextEdit::default(),
            sample_masked: None,
            sample_tokens: Vec::new(),
            sample_restored: None,
            vault_category: "payment_card".into(),
            vault_category_dd_open: false,
            vault_label_input: TextEdit::default(),
            vault_value_input: TextEdit::default(),
            vault_token_input: TextEdit::default(),
            vault_require_approval: true,
        }
    }
}

impl ProfilePageState {
    pub fn close_dropdowns(&mut self) {
        self.people_open_relation_dd = None;
        self.wallet_app_dd_open = false;
        self.test_chain_dd_open = false;
        self.test_asset_dd_open = false;
        self.vault_category_dd_open = false;
    }

    pub fn draft_record(&self) -> UserProfileRecord {
        UserProfileRecord {
            name: self.name_input.text.clone(),
            place: self.place_input.text.clone(),
            country: self.country_input.text.clone(),
            dob: self.dob_input.text.clone(),
            interests: parse_interests_csv(&self.interests_input.text),
            job: self.job_input.text.clone(),
            updated_at_ms: None,
        }
    }

    pub fn apply_profile_response(&mut self, resp: UserProfileResponse) {
        self.profile_status = resp.status;
        self.saved_line = resp.line;
        self.tokenized_line = resp.tokenized_line;
        self.privacy_protected = resp.privacy_protected;
        if resp.status == UserProfileStatus::Saved {
            self.name_input = TextEdit::new(&resp.profile.name);
            self.place_input = TextEdit::new(&resp.profile.place);
            self.country_input = TextEdit::new(&resp.profile.country);
            self.dob_input = TextEdit::new(&resp.profile.dob);
            self.job_input = TextEdit::new(&resp.profile.job);
            self.interests_input = TextEdit::new(resp.profile.interests.join(", "));
        }
    }
}

impl WatchmanState {
    pub fn set_profile_tab(&mut self, tab: ProfileTab) {
        self.profile.tab = tab;
        self.profile.close_dropdowns();
        if !self.profile.loaded && !self.profile.loading {
            self.refresh_profile_all();
        }
    }

    /// Loads ALL 4 Profile tabs' real `inmem` HTTP state off-thread:
    /// - `GET /memory/user/profile`
    /// - `GET /memory/dna/snapshot` (relationships from WhatsApp/Email/X/Chat)
    /// - `GET /memory/privacy/crypto`
    /// - `GET /memory/privacy/ai-view` (Privacy Shield + Personal Vault cards/links/secrets)
    pub fn refresh_profile_all(&mut self) {
        if self.profile.loading {
            return;
        }
        self.profile.loading = true;
        let Some(app) = self.app_handle.clone() else {
            self.profile.loading = false;
            self.profile.loaded = true;
            self.profile.people_loaded = true;
            return;
        };
        std::thread::spawn(move || {
            let prof_res = fetch_user_profile_typed();
            let people_res = fetch_dna_relationships();
            let crypto_res = fetch_crypto_state();
            let privacy_res = fetch_privacy_ai_view();
            app.update_if(move |st, _| {
                st.profile.loading = false;
                st.profile.loaded = true;
                if let Ok(resp) = prof_res {
                    st.uma.user_profile = resp.profile.clone();
                    st.uma.user_profile_status = resp.status;
                    if !resp.line.is_empty() {
                        st.host.profile_summary = Some(resp.line.clone());
                    }
                    st.profile.apply_profile_response(resp);
                }
                if let Ok(people) = people_res {
                    st.profile.people = people;
                }
                st.profile.people_loaded = true;
                if let Ok(crypto) = crypto_res {
                    if st.profile.wc_project_id_input.text.is_empty()
                        && !crypto.walletconnect_project_id.is_empty()
                    {
                        st.profile.wc_project_id_input =
                            TextEdit::new(&crypto.walletconnect_project_id);
                    }
                    st.profile.crypto = Some(crypto);
                }
                if let Ok(priv_view) = privacy_res {
                    st.profile.privacy = Some(priv_view);
                }
                true
            });
        });
    }

    // ── 1. About You actions ─────────────────────────────────────────────────

    pub fn save_profile_about(&mut self) {
        if self.profile.about_saving {
            return;
        }
        let rec = self.profile.draft_record();
        let errs = validate_user_profile(&rec);
        if let Some((_, first_err)) = errs.into_iter().next() {
            self.profile.about_error = Some(first_err);
            self.profile.about_saved_ok = false;
            return;
        }
        self.profile.about_error = None;
        self.profile.about_saved_ok = false;
        let Some(app) = self.app_handle.clone() else {
            self.profile.profile_status = UserProfileStatus::Saved;
            self.profile.saved_line = rec.name.to_string();
            self.profile.about_saved_ok = true;
            return;
        };
        self.profile.about_saving = true;
        std::thread::spawn(move || {
            let res = save_user_profile_typed(&rec);
            let priv_after = fetch_privacy_ai_view().ok();
            app.update_if(move |st, _| {
                st.profile.about_saving = false;
                match res {
                    Ok(resp) => {
                        st.uma.user_profile = resp.profile.clone();
                        st.uma.user_profile_status = resp.status;
                        if !resp.line.is_empty() {
                            st.host.profile_summary = Some(resp.line.clone());
                        }
                        st.profile.apply_profile_response(resp);
                        st.profile.about_saved_ok = true;
                        st.profile.about_error = None;
                        if let Some(pv) = priv_after {
                            st.profile.privacy = Some(pv);
                        }
                        st.push_notice(
                            NoticeKind::Success,
                            "Profile saved",
                            Some("Every chat, agent and voice reply now knows who you are.".into()),
                            Some("profile"),
                        );
                    }
                    Err(e) => {
                        st.profile.about_error = Some(e);
                    }
                }
                true
            });
        });
    }

    pub fn dictate_about_you_note(&mut self) {
        if self.profile.tell_recording {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.profile.tell_recording = true;
        self.profile.tell_notice = Some("Listening for 5 seconds… speak freely about yourself.".into());
        std::thread::spawn(move || {
            let res = watchman_engine::dictate_once_to_text(5_000);
            app.update_if(move |st, _| {
                st.profile.tell_recording = false;
                match res {
                    Ok(spoken) if !spoken.trim().is_empty() => {
                        let cur = st.profile.tell_note_input.text.trim();
                        let next = if cur.is_empty() {
                            spoken.trim().to_string()
                        } else {
                            format!("{cur} {}", spoken.trim())
                        };
                        st.profile.tell_note_input = TextEdit::new(&next);
                        st.profile.tell_notice = Some("Heard your note. Click \"Fill in form\" to extract fields.".into());
                    }
                    Ok(_) => {
                        st.profile.tell_notice = Some("No speech heard — try again or type your note.".into());
                    }
                    Err(e) => {
                        st.profile.tell_notice = Some(format!("Mic unavailable: {e}. You can type your note below."));
                    }
                }
                true
            });
        });
    }

    pub fn summarize_about_you_action(&mut self) {
        if self.profile.tell_summarizing {
            return;
        }
        let note = self.profile.tell_note_input.text.clone();
        if note.trim().is_empty() {
            self.profile.tell_notice = Some("Speak or type a note about yourself first.".into());
            return;
        }
        let existing = self.profile.draft_record();
        let Some(app) = self.app_handle.clone() else {
            if let Ok(filled) = summarize_about_you_note(&note, &existing) {
                self.profile.name_input = TextEdit::new(&filled.name);
                self.profile.place_input = TextEdit::new(&filled.place);
                self.profile.country_input = TextEdit::new(&filled.country);
                self.profile.dob_input = TextEdit::new(&filled.dob);
                self.profile.job_input = TextEdit::new(&filled.job);
                self.profile.interests_input = TextEdit::new(filled.interests.join(", "));
                self.profile.tell_modal_open = false;
            }
            return;
        };
        self.profile.tell_summarizing = true;
        self.profile.tell_notice = Some("Extracting profile fields locally…".into());
        std::thread::spawn(move || {
            let res = summarize_about_you_note(&note, &existing);
            app.update_if(move |st, _| {
                st.profile.tell_summarizing = false;
                match res {
                    Ok(filled) => {
                        st.profile.name_input = TextEdit::new(&filled.name);
                        st.profile.place_input = TextEdit::new(&filled.place);
                        st.profile.country_input = TextEdit::new(&filled.country);
                        st.profile.dob_input = TextEdit::new(&filled.dob);
                        st.profile.job_input = TextEdit::new(&filled.job);
                        st.profile.interests_input = TextEdit::new(filled.interests.join(", "));
                        st.profile.about_saved_ok = false;
                        st.profile.tell_modal_open = false;
                        st.profile.tell_notice = Some("Filled from your note. Check fields and press Save.".into());
                    }
                    Err(e) => {
                        st.profile.tell_notice = Some(e);
                    }
                }
                true
            });
        });
    }

    // ── 2. People (Contacts + Relationships) actions ─────────────────────────

    pub fn update_person_relation_action(&mut self, contact_id: String, next_relation: String) {
        self.profile.people_open_relation_dd = None;
        let all = self.profile.people.clone();
        let Some(app) = self.app_handle.clone() else {
            if let Some(p) = self.profile.people.iter_mut().find(|x| x.contact_id == contact_id) {
                p.relation = next_relation;
            }
            return;
        };
        self.profile.people_busy_id = Some(contact_id.clone());
        std::thread::spawn(move || {
            let res = update_dna_relationship_relation(&contact_id, &next_relation, &all);
            let reloaded = fetch_dna_relationships().ok();
            app.update_if(move |st, _| {
                st.profile.people_busy_id = None;
                if let Some(list) = reloaded {
                    st.profile.people = list;
                }
                if let Err(e) = res {
                    st.push_notice(
                        NoticeKind::Error,
                        "Could not update relationship",
                        Some(e),
                        Some("profile"),
                    );
                }
                true
            });
        });
    }

    pub fn save_person_identity_action(&mut self, contact_id: String) {
        let trimmed_name = self.profile.people_draft_name.text.trim().to_string();
        if trimmed_name.is_empty() {
            return;
        }
        let existing_notes = self
            .profile
            .people
            .iter()
            .find(|p| p.contact_id == contact_id)
            .map(|p| p.tone_notes.clone())
            .unwrap_or_default();
        let next_notes =
            write_relationship_aliases(&existing_notes, &self.profile.people_draft_aliases.text);
        let Some(app) = self.app_handle.clone() else {
            if let Some(p) = self.profile.people.iter_mut().find(|x| x.contact_id == contact_id) {
                p.display_name = trimmed_name;
                p.tone_notes = next_notes;
            }
            self.profile.people_editing_id = None;
            return;
        };
        self.profile.people_busy_id = Some(contact_id.clone());
        std::thread::spawn(move || {
            let res = update_dna_relationship_identity(&contact_id, &trimmed_name, &next_notes);
            let reloaded = fetch_dna_relationships().ok();
            app.update_if(move |st, _| {
                st.profile.people_busy_id = None;
                if let Some(list) = reloaded {
                    st.profile.people = list;
                }
                match res {
                    Ok(()) => st.profile.people_editing_id = None,
                    Err(e) => st.push_notice(
                        NoticeKind::Error,
                        "Could not save contact",
                        Some(e),
                        Some("profile"),
                    ),
                }
                true
            });
        });
    }

    pub fn sync_people_contacts_action(&mut self) {
        if self.profile.people_syncing {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.profile.people_syncing = true;
        std::thread::spawn(move || {
            let sync_res = sync_people_contacts_live();
            let people = fetch_dna_relationships().ok();
            app.update_if(move |st, _| {
                st.profile.people_syncing = false;
                if let Some(list) = people {
                    st.profile.people = list;
                }
                match sync_res {
                    Ok(_) => st.push_notice(
                        NoticeKind::Success,
                        "Contacts synced",
                        Some("Refreshed WhatsApp, Email, X, and chat relationships from DNA.".into()),
                        Some("profile"),
                    ),
                    Err(e) => st.push_notice(
                        NoticeKind::Warning,
                        "Sync finished with notice",
                        Some(e),
                        Some("profile"),
                    ),
                }
                true
            });
        });
    }

    // ── 3. Payments (Crypto Web3 + Local Payment Cards/Links) actions ────────

    pub fn save_wc_project_id_action(&mut self) {
        let pid = self.profile.wc_project_id_input.text.trim().to_string();
        let Some(app) = self.app_handle.clone() else {
            self.profile.crypto_notice = Some("WalletConnect Project ID saved locally.".into());
            return;
        };
        self.profile.crypto_busy = true;
        self.profile.crypto_error = None;
        self.profile.crypto_notice = None;
        std::thread::spawn(move || {
            let res = update_crypto_config(Some(&pid), None);
            let reloaded = fetch_crypto_state().ok();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                if let Some(c) = reloaded {
                    st.profile.crypto = Some(c);
                }
                match res {
                    Ok(()) => st.profile.crypto_notice = Some("WalletConnect Project ID saved locally.".into()),
                    Err(e) => st.profile.crypto_error = Some(e),
                }
                true
            });
        });
    }

    pub fn toggle_crypto_auto_push_action(&mut self) {
        let next = !self
            .profile
            .crypto
            .as_ref()
            .is_some_and(|c| c.auto_push_to_mobile);
        let Some(app) = self.app_handle.clone() else {
            if let Some(c) = self.profile.crypto.as_mut() {
                c.auto_push_to_mobile = next;
            }
            return;
        };
        self.profile.crypto_busy = true;
        std::thread::spawn(move || {
            let res = update_crypto_config(None, Some(next));
            let reloaded = fetch_crypto_state().ok();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                if let Some(c) = reloaded {
                    st.profile.crypto = Some(c);
                }
                if let Err(e) = res {
                    st.profile.crypto_error = Some(e);
                }
                true
            });
        });
    }

    pub fn toggle_wallet_chain(&mut self, chain_id: &str) {
        if let Some(pos) = self.profile.wallet_chains.iter().position(|c| c == chain_id) {
            if self.profile.wallet_chains.len() > 1 {
                self.profile.wallet_chains.remove(pos);
            }
        } else {
            self.profile.wallet_chains.push(chain_id.to_string());
        }
    }

    pub fn add_crypto_wallet_action(&mut self) {
        let label = self.profile.wallet_label_input.text.trim().to_string();
        let addr = self.profile.wallet_address_input.text.trim().to_string();
        if label.is_empty() || addr.is_empty() {
            self.profile.crypto_error = Some("Enter both a wallet label and a 0x Web3 address.".into());
            return;
        }
        let app_kind = self.profile.wallet_app.clone();
        let chains = self.profile.wallet_chains.clone();
        let is_default = self
            .profile
            .crypto
            .as_ref()
            .is_none_or(|c| c.wallets.is_empty());
        let Some(app) = self.app_handle.clone() else {
            self.profile.crypto_notice = Some("Web3 wallet saved to your Profile.".into());
            return;
        };
        self.profile.crypto_busy = true;
        self.profile.crypto_error = None;
        self.profile.crypto_notice = None;
        std::thread::spawn(move || {
            let res = save_crypto_wallet(&label, &addr, &app_kind, &chains, is_default);
            let reloaded = fetch_crypto_state().ok();
            let priv_after = fetch_privacy_ai_view().ok();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                if let Some(c) = reloaded {
                    st.profile.crypto = Some(c);
                }
                if let Some(pv) = priv_after {
                    st.profile.privacy = Some(pv);
                }
                match res {
                    Ok(_) => {
                        st.profile.wallet_label_input = TextEdit::default();
                        st.profile.wallet_address_input = TextEdit::default();
                        st.profile.crypto_notice = Some("Web3 wallet saved & masked from cloud AI.".into());
                    }
                    Err(e) => st.profile.crypto_error = Some(e),
                }
                true
            });
        });
    }

    pub fn remove_crypto_wallet_action(&mut self, id: String) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.profile.crypto_busy = true;
        std::thread::spawn(move || {
            let res = remove_crypto_wallet(&id);
            let reloaded = fetch_crypto_state().ok();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                if let Some(c) = reloaded {
                    st.profile.crypto = Some(c);
                }
                if let Err(e) = res {
                    st.profile.crypto_error = Some(e);
                }
                true
            });
        });
    }

    pub fn prepare_test_crypto_tx_action(&mut self) {
        let chain = self.profile.test_chain.clone();
        let asset = self.profile.test_asset.clone();
        let to = self.profile.test_to_input.text.trim().to_string();
        let amount = self.profile.test_amount_input.text.trim().to_string();
        let reason = self.profile.test_reason_input.text.trim().to_string();
        if to.is_empty() || amount.is_empty() {
            self.profile.crypto_error = Some("Enter both recipient 0x address and amount.".into());
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.profile.crypto_busy = true;
        self.profile.crypto_error = None;
        std::thread::spawn(move || {
            let res = prepare_crypto_payment(&chain, &to, &amount, &asset, "Watchman Test", &reason);
            let reloaded = fetch_crypto_state().ok();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                if let Some(c) = reloaded {
                    st.profile.crypto = Some(c);
                }
                match res {
                    Ok(req) => {
                        st.profile.show_test_prepare = false;
                        st.profile.qr_request_id = Some(req.id);
                        st.profile.crypto_notice = Some(
                            "Prepared payment queued. Scan the EIP-681 QR or approve in your mobile wallet.".into(),
                        );
                    }
                    Err(e) => st.profile.crypto_error = Some(e),
                }
                true
            });
        });
    }

    pub fn cancel_crypto_request_action(&mut self, id: String) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.profile.crypto_busy = true;
        std::thread::spawn(move || {
            let _ = update_crypto_request_status(&id, "cancelled", None, None);
            let reloaded = fetch_crypto_state().ok();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                if let Some(c) = reloaded {
                    st.profile.crypto = Some(c);
                }
                true
            });
        });
    }

    pub fn refresh_crypto_signing_requests_action(&mut self) {
        let Some(app) = self.app_handle.clone() else {
            self.profile.crypto_notice = Some("Refreshed pending signing requests.".into());
            return;
        };
        self.profile.crypto_busy = true;
        self.profile.crypto_error = None;
        std::thread::spawn(move || {
            let res = watchman_engine::fetch_crypto_signing_requests();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                match res {
                    Ok(reqs) => {
                        let count = reqs.len();
                        if let Some(c) = st.profile.crypto.as_mut() {
                            c.requests = reqs;
                        }
                        st.profile.crypto_notice =
                            Some(format!("Loaded {count} crypto signing request(s)."));
                    }
                    Err(e) => st.profile.crypto_error = Some(e),
                }
                true
            });
        });
    }

    pub fn set_test_crypto_chain(&mut self, chain_id: String) {
        let spec = crypto_chain_spec(&chain_id);
        self.profile.test_chain = spec.id.to_string();
        self.profile.test_asset = spec.native_symbol.to_string();
        self.profile.test_chain_dd_open = false;
    }

    /// Saves a Payment Card or Payment Link directly into the encrypted local Privacy Vault
    /// (`POST /memory/privacy/vault`) so cloud AI sees only `{{CARD_...}}` tokens.
    pub fn add_payment_card_action(&mut self) {
        let cat = self.profile.card_kind.clone();
        let label = self.profile.card_label_input.text.trim().to_string();
        let value = self.profile.card_value_input.text.trim().to_string();
        let token = self.profile.card_token_input.text.trim().to_string();
        let require_approval = self.profile.card_require_approval;
        if label.is_empty() || value.is_empty() {
            self.profile.crypto_error = Some("Enter both a safe label (visible to AI) and the card or link value (stays local).".into());
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            self.profile.crypto_notice = Some("Payment method stored locally in Privacy Vault.".into());
            return;
        };
        self.profile.crypto_busy = true;
        self.profile.crypto_error = None;
        std::thread::spawn(move || {
            let tok_opt = (!token.is_empty()).then_some(token.as_str());
            let res = save_privacy_vault_item(&cat, &label, tok_opt, &value, require_approval);
            let priv_after = fetch_privacy_ai_view().ok();
            app.update_if(move |st, _| {
                st.profile.crypto_busy = false;
                if let Some(pv) = priv_after {
                    st.profile.privacy = Some(pv);
                }
                match res {
                    Ok(_) => {
                        st.profile.card_label_input = TextEdit::default();
                        st.profile.card_value_input = TextEdit::default();
                        st.profile.card_token_input = TextEdit::default();
                        st.profile.crypto_notice =
                            Some("Saved locally. Cloud AI sees only the safe label & token.".into());
                    }
                    Err(e) => st.profile.crypto_error = Some(e),
                }
                true
            });
        });
    }

    // ── 4. Privacy Shield & Personal Vault actions ───────────────────────────

    pub fn toggle_privacy_master_action(&mut self) {
        let next = !self
            .profile
            .privacy
            .as_ref()
            .is_some_and(|p| p.protect_profile_from_cloud);
        let Some(app) = self.app_handle.clone() else {
            if let Some(p) = self.profile.privacy.as_mut() {
                p.protect_profile_from_cloud = next;
            }
            return;
        };
        self.profile.privacy_busy = true;
        self.profile.privacy_error = None;
        std::thread::spawn(move || {
            let res = update_privacy_policy(Some(next), None, None);
            let pv = fetch_privacy_ai_view().ok();
            let prof = fetch_user_profile_typed().ok();
            app.update_if(move |st, _| {
                st.profile.privacy_busy = false;
                if let Some(v) = pv {
                    st.profile.privacy = Some(v);
                }
                if let Some(p) = prof {
                    st.profile.apply_profile_response(p);
                }
                if let Err(e) = res {
                    st.profile.privacy_error = Some(e);
                }
                true
            });
        });
    }

    pub fn toggle_privacy_contacts_action(&mut self) {
        let next = !self
            .profile
            .privacy
            .as_ref()
            .is_some_and(|p| p.protect_contacts_from_cloud);
        let Some(app) = self.app_handle.clone() else {
            if let Some(p) = self.profile.privacy.as_mut() {
                p.protect_contacts_from_cloud = next;
            }
            return;
        };
        self.profile.privacy_busy = true;
        self.profile.privacy_error = None;
        std::thread::spawn(move || {
            let res = update_privacy_policy(None, Some(next), None);
            let pv = fetch_privacy_ai_view().ok();
            app.update_if(move |st, _| {
                st.profile.privacy_busy = false;
                if let Some(v) = pv {
                    st.profile.privacy = Some(v);
                }
                if let Err(e) = res {
                    st.profile.privacy_error = Some(e);
                }
                true
            });
        });
    }

    pub fn toggle_privacy_field_action(&mut self, field_id: String) {
        let mut next_fields = self
            .profile
            .privacy
            .as_ref()
            .map(|p| p.protected_fields.clone())
            .unwrap_or_default();
        if let Some(pos) = next_fields
            .iter()
            .position(|f| f.eq_ignore_ascii_case(&field_id))
        {
            next_fields.remove(pos);
        } else {
            next_fields.push(field_id);
        }
        let Some(app) = self.app_handle.clone() else {
            if let Some(p) = self.profile.privacy.as_mut() {
                p.protected_fields = next_fields;
            }
            return;
        };
        self.profile.privacy_busy = true;
        self.profile.privacy_error = None;
        std::thread::spawn(move || {
            let res = update_privacy_policy(None, None, Some(&next_fields));
            let pv = fetch_privacy_ai_view().ok();
            app.update_if(move |st, _| {
                st.profile.privacy_busy = false;
                if let Some(v) = pv {
                    st.profile.privacy = Some(v);
                }
                if let Err(e) = res {
                    st.profile.privacy_error = Some(e);
                }
                true
            });
        });
    }

    pub fn preview_privacy_tokenize_action(&mut self) {
        let sample = self.profile.sample_input.text.clone();
        if sample.trim().is_empty() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            self.profile.sample_masked = Some(sample);
            self.profile.sample_tokens.clear();
            self.profile.sample_restored = None;
            return;
        };
        self.profile.privacy_busy = true;
        std::thread::spawn(move || {
            let res = tokenize_for_cloud_typed(&sample);
            app.update_if(move |st, _| {
                st.profile.privacy_busy = false;
                match res {
                    Ok(tok) => {
                        st.profile.sample_masked = Some(tok.text);
                        st.profile.sample_tokens = tok.tokens_used;
                        st.profile.sample_restored = None;
                    }
                    Err(e) => st.profile.privacy_error = Some(e),
                }
                true
            });
        });
    }

    pub fn restore_privacy_detokenize_action(&mut self) {
        let masked = self
            .profile
            .sample_masked
            .clone()
            .unwrap_or_else(|| self.profile.sample_input.text.clone());
        if masked.trim().is_empty() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            self.profile.sample_restored = Some(masked);
            return;
        };
        self.profile.privacy_busy = true;
        std::thread::spawn(move || {
            let res = detokenize_local_typed(&masked);
            app.update_if(move |st, _| {
                st.profile.privacy_busy = false;
                match res {
                    Ok(restored) => st.profile.sample_restored = Some(restored),
                    Err(e) => st.profile.privacy_error = Some(e),
                }
                true
            });
        });
    }

    pub fn set_vault_category(&mut self, cat_id: String) {
        let spec = vault_category_spec(&cat_id);
        self.profile.vault_category = spec.id.to_string();
        self.profile.vault_require_approval = spec.default_approval;
        self.profile.vault_category_dd_open = false;
    }

    pub fn add_vault_item_action(&mut self) {
        let cat = self.profile.vault_category.clone();
        let label = self.profile.vault_label_input.text.trim().to_string();
        let value = self.profile.vault_value_input.text.trim().to_string();
        let token = self.profile.vault_token_input.text.trim().to_string();
        let req_approval = self.profile.vault_require_approval;
        if label.is_empty() || value.is_empty() {
            self.profile.privacy_error = Some("Please provide both a safe label and a secret value.".into());
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.profile.privacy_busy = true;
        self.profile.privacy_error = None;
        std::thread::spawn(move || {
            let tok_opt = (!token.is_empty()).then_some(token.as_str());
            let res = save_privacy_vault_item(&cat, &label, tok_opt, &value, req_approval);
            let pv = fetch_privacy_ai_view().ok();
            app.update_if(move |st, _| {
                st.profile.privacy_busy = false;
                if let Some(v) = pv {
                    st.profile.privacy = Some(v);
                }
                match res {
                    Ok(_) => {
                        st.profile.vault_label_input = TextEdit::default();
                        st.profile.vault_value_input = TextEdit::default();
                        st.profile.vault_token_input = TextEdit::default();
                        st.push_notice(
                            NoticeKind::Success,
                            "Added to Local Vault",
                            Some("Protected locally; cloud AI sees only the safe token.".into()),
                            Some("privacy"),
                        );
                    }
                    Err(e) => st.profile.privacy_error = Some(e),
                }
                true
            });
        });
    }

    pub fn remove_vault_item_action(&mut self, id: String) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.profile.privacy_busy = true;
        self.profile.privacy_error = None;
        std::thread::spawn(move || {
            let res = remove_privacy_vault_item(&id);
            let pv = fetch_privacy_ai_view().ok();
            app.update_if(move |st, _| {
                st.profile.privacy_busy = false;
                if let Some(v) = pv {
                    st.profile.privacy = Some(v);
                }
                if let Err(e) = res {
                    st.profile.privacy_error = Some(e);
                }
                true
            });
        });
    }
}
