package com.bookingdesk.app

import android.accounts.Account
import android.accounts.AccountManager
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewAssetLoader
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import org.json.JSONObject

class MainActivity : ComponentActivity() {

    companion object {
        // Read and write Google Sheets the user can already open, and see the names of their Drive files
        // (to list their sheets on the "Choose your sheet" screen). No other Google data.
        val SCOPES = listOf(
            Scope("https://www.googleapis.com/auth/spreadsheets"),
            Scope("https://www.googleapis.com/auth/drive.metadata.readonly")
        )
        const val HOST = "appassets.androidplatform.net"
    }

    private lateinit var web: WebView
    private val prefs by lazy { getSharedPreferences("booking_desk", MODE_PRIVATE) }
    private var pendingCb: String? = null
    // Account picked in the chooser, saved only once Google grants access.
    private var pendingAccount: String? = null

    private val chooseLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
            val cb = pendingCb ?: return@registerForActivityResult
            pendingCb = null
            val name = res.data?.getStringExtra(AccountManager.KEY_ACCOUNT_NAME)
            if (res.resultCode != RESULT_OK || name.isNullOrBlank()) {
                deliver(cb, null, "Sign-in was cancelled.")
            } else {
                authorize(cb, name)
            }
        }

    private val authLauncher =
        registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { res ->
            val cb = pendingCb ?: return@registerForActivityResult
            pendingCb = null
            val name = pendingAccount
            pendingAccount = null
            if (res.resultCode != RESULT_OK) {
                deliver(cb, null, "Google sign-in was cancelled.")
                return@registerForActivityResult
            }
            try {
                val r = Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(res.data)
                if (r.accessToken != null && name != null) saveAccount(name)
                deliver(cb, r.accessToken, if (r.accessToken == null) "Google gave no access token." else null)
            } catch (e: ApiException) {
                deliver(cb, null, "Google sign-in failed (code ${e.statusCode}).")
            }
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        setContentView(web)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.addJavascriptInterface(Bridge(), "BDNative")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (uri.host == HOST) return false
                openOutside(uri)
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        web.loadUrl("https://$HOST/assets/index.html")
    }

    // Call opens the phone dialer with the number filled in. WhatsApp and Airbnb links open their apps when installed.
    private fun openOutside(uri: Uri) {
        val intent = if (uri.scheme == "tel") Intent(Intent.ACTION_DIAL, uri) else Intent(Intent.ACTION_VIEW, uri)
        try {
            startActivity(intent)
        } catch (e: Exception) {
            Toast.makeText(this, "No app on this phone can open that.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun account(): String = prefs.getString("account", "") ?: ""

    private fun saveAccount(name: String) {
        // A different account may not be able to open the old sheet, so the sheet is kept only for the same account.
        if (name != account()) prefs.edit().putString("account", name).remove("sheet_id").apply()
    }

    // Shows Android's account chooser (with "Add account"), then asks Google for access for that account.
    private fun chooseAccount(cb: String) {
        val current = account().takeIf { it.isNotBlank() }?.let { Account(it, "com.google") }
        val intent = AccountManager.newChooseAccountIntent(
            current, null, arrayOf("com.google"), null, null, null, null
        )
        pendingCb = cb
        try {
            chooseLauncher.launch(intent)
        } catch (e: Exception) {
            pendingCb = null
            deliver(cb, null, "This phone couldn't show the Google account list.")
        }
    }

    private fun authorize(cb: String, name: String) {
        val req = AuthorizationRequest.builder()
            .setRequestedScopes(SCOPES)
            .setAccount(Account(name, "com.google"))
            .build()
        Identity.getAuthorizationClient(this).authorize(req)
            .addOnSuccessListener { r ->
                if (r.hasResolution()) {
                    val pi = r.pendingIntent
                    if (pi == null) {
                        deliver(cb, null, "Google sign-in could not start.")
                    } else {
                        pendingCb = cb
                        pendingAccount = name
                        authLauncher.launch(IntentSenderRequest.Builder(pi.intentSender).build())
                    }
                } else {
                    if (r.accessToken != null) saveAccount(name)
                    deliver(cb, r.accessToken, if (r.accessToken == null) "Google gave no access token." else null)
                }
            }
            .addOnFailureListener { e ->
                val code = (e as? ApiException)?.statusCode
                deliver(cb, null, "Google sign-in failed" + (code?.let { " (code $it)" } ?: "") + ".")
            }
    }

    private fun q(s: String?): String = if (s == null) "null" else JSONObject.quote(s)

    private fun deliver(cb: String, token: String?, err: String?) {
        runOnUiThread {
            web.evaluateJavascript("window.__bdToken && window.__bdToken(${q(cb)}, ${q(token)}, ${q(err)})", null)
        }
    }

    inner class Bridge {
        @JavascriptInterface
        fun getSheetId(): String = prefs.getString("sheet_id", "") ?: ""

        @JavascriptInterface
        fun setSheetId(id: String) { prefs.edit().putString("sheet_id", id).apply() }

        @JavascriptInterface
        fun clearSheet() { prefs.edit().remove("sheet_id").apply() }

        @JavascriptInterface
        fun getAccount(): String = account()

        // Sign in or switch account: always shows the account chooser.
        @JavascriptInterface
        fun signIn(cb: String) { runOnUiThread { chooseAccount(cb) } }

        // Fresh token for the saved account (no chooser). If no account is saved, the page shows the sign-in screen.
        @JavascriptInterface
        fun requestToken(cb: String) {
            runOnUiThread {
                val name = account()
                if (name.isBlank()) deliver(cb, null, "Please sign in with Google.") else authorize(cb, name)
            }
        }

        @JavascriptInterface
        fun signOut() { prefs.edit().remove("account").remove("sheet_id").apply() }

        @JavascriptInterface
        fun version(): String = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: ""
        } catch (e: Exception) { "" }

        @JavascriptInterface
        fun copy(text: String) {
            runOnUiThread {
                getSystemService(ClipboardManager::class.java)
                    ?.setPrimaryClip(ClipData.newPlainText("Phone number", text))
            }
        }
    }
}
