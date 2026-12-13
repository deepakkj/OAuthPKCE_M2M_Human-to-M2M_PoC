<#--
  Custom consent screen — "Connect to Core App" (Option 1: theme override).
  Overrides keycloak.v2's login-oauth-grant.ftl (the consent template name in
  Keycloak 26.8.2; the legacy consent.ftl no longer exists).

  CONTRACT WITH KEYCLOAK (do not change):
    * form posts to ${url.oauthAction} (url.oauthAction)
    * hidden input name="code" value="${oauth.code}"
    * submit inputs name="accept" (id kc-login) / name="cancel" (id kc-cancel)
    * client name / scope text rendered via advancedMsg()/msg() exactly as
      upstream, so untrusted client metadata stays escaped.
  Everything else (headings, scope presentation, explainer copy, badges) is
  presentation only and lives in this template + css/consent.css.
-->
<#import "template.ftl" as layout>
<@layout.registrationLayout bodyClass="oauth"; section>
    <#if section = "header">
        <#if client.attributes.logoUri??>
            <img src="${client.attributes.logoUri}"/>
        </#if>
        <p>Connect to Core App</p>
    <#elseif section = "form">
        <div id="kc-oauth" class="content-area core-consent">
            <#if client.name?has_content>
                <#assign appName>${advancedMsg(client.name)}</#assign>
            <#else>
                <#assign appName>${client.clientId}</#assign>
            </#if>

            <p class="core-consent__lead">
                <strong>${appName}</strong> is asking to act on your behalf in Core.
                Review the access below, then allow or cancel.
            </p>

            <h3 class="core-consent__heading">Access being granted</h3>
            <ul class="core-consent__scopes ${properties.kcListClass!}">
                <#if oauth.clientScopesRequested??>
                    <#list oauth.clientScopesRequested as clientScope>
                        <li class="core-consent__scope">
                            <span class="core-consent__scope-label"><#if !clientScope.parameterizedScopeParameter??>
                                        ${advancedMsg(clientScope.consentScreenText)}
                                    <#else>
                                        ${advancedMsg(clientScope.consentScreenText, clientScope.parameterizedScopeParameter)}
                                </#if></span>
                            <#-- KC 26.8.2 consent model exposes consentScreenText +
                                 parameterizedScopeParameter only (no scope name), verified
                                 live; badges key off our seed consent labels (design §2). -->
                            <#if clientScope.consentScreenText?contains("Create demo")>
                                <span class="core-consent__badge core-consent__badge--write">Write access</span>
                            <#elseif clientScope.consentScreenText?contains("ffline")>
                                <span class="core-consent__badge">Stays connected</span>
                            <#elseif clientScope.consentScreenText?contains("setup only")>
                                <span class="core-consent__badge">Setup only</span>
                            </#if>
                        </li>
                    </#list>
                </#if>
            </ul>

            <#if client.attributes.policyUri?? || client.attributes.tosUri??>
                <h3 class="core-consent__heading">
                    <#if client.name?has_content>
                        ${msg("oauthGrantInformation",advancedMsg(client.name))}
                    <#else>
                        ${msg("oauthGrantInformation",client.clientId)}
                    </#if>
                    <#if client.attributes.tosUri??>
                        ${msg("oauthGrantReview")}
                        <a href="${client.attributes.tosUri}" target="_blank">${msg("oauthGrantTos")}</a>
                    </#if>
                    <#if client.attributes.policyUri??>
                        ${msg("oauthGrantReview")}
                        <a href="${client.attributes.policyUri}" target="_blank">${msg("oauthGrantPolicy")}</a>
                    </#if>
                </h3>
            </#if>

            <div class="core-consent__note" role="note">
                <p>
                    <strong>You stay in control.</strong> You can revoke this access at any
                    time in Core&nbsp;App → Connected Apps; the connection stops immediately.
                    ${appName} never sees your Core password, and it can only use the
                    access listed above.
                </p>
            </div>

            <form class="form-actions ${properties.kcFormClass!} ${properties.kcMarginTopClass!}" action="${url.oauthAction}" method="POST">
                <input type="hidden" name="code" value="${oauth.code}">
                <div class="${properties.kcFormGroupClass!}">
                    <div id="kc-form-buttons">
                        <div class="${properties.kcFormButtonsWrapperClass!}">
                            <input class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonLargeClass!}" name="accept" id="kc-login" type="submit" value="Allow access"/>
                            <input class="${properties.kcButtonClass!} ${properties.kcButtonDefaultClass!} ${properties.kcButtonLargeClass!}" name="cancel" id="kc-cancel" type="submit" value="Cancel"/>
                        </div>
                    </div>
                </div>
            </form>
            <div class="clearfix"></div>
        </div>
    </#if>
</@layout.registrationLayout>
