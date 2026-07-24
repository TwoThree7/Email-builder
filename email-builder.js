/* =========================================================================
   EMAIL RENDERER — page script
   -------------------------------------------------------------------------
   Contents:
     1.  Global state
     2.  Page initialisation
     3.  Two-way preview renderer (textarea <-> editable iframe)
     4.  Preview controls (device toggle / mobile width / zoom)
     5.  Template offcanvas
     6.  Formatting toolbar (bold / italic / underline)
     7.  Link tool
     8.  Font size tool + preview selection tracking
     9.  Source analysis (extract colours / images / variables from the HTML)
     10. Side-panel tag builders (colour pills, image cards, variable tags)
         + image upload (dropzone -> tags)
     11. Abzorb colour table (DataTables)
     12. Send email
     13. Clipboard copy + misc UI events
   ========================================================================= */


/* =========================================================================
   1. GLOBAL STATE
   ========================================================================= */

// Images uploaded through the dropzone modal, shown as removable tags:
// [{ src: <base64 data URI>, alt: <file name> }]
var images = [];

// Current device/zoom settings for the preview frame
var previewState = { device: 'desktop', zoom: 100, mobileWidth: 375 };

// On-screen preview height; must match the #frame-stage / #render-frame CSS height
var PREVIEW_HEIGHT = 840;

// DataTable instance for #abz-colour-table
var colourTable = null;

// Selection snapshot taken when the link dropdown opens (link tool only)
let savedLinkRange = null;

// Live selection target kept up to date by initPreviewSelectionTracking();
// consumed by the font size tool
let savedSelectionRange = null;


/* =========================================================================
   2. PAGE INITIALISATION
   ========================================================================= */

$(document).ready(function () {
    //buildColourTable();
    //buildImageTable();
    buildColourWheel();
    buildAbzColourTable(abzColours);
    initPreviewControls();
    buildTemplateOffCanvas();
    initImageUpload();

    // Paint the image tag panel (and its "+" card) from the initial source —
    // otherwise it stays empty until the first keyup in the textarea
    refreshImgTags();

    // Toolbar bindings on parent-page elements — bind once
    initFormattingToolbar();
    initLinkTool();
    initFontSizeTool();

    // Bindings on the iframe's document — also re-run on every preview render
    bindPreviewDocumentEvents();
    $('#template-generic > div.template-info > div.template-actions > button').click();
});

// Everything that binds to the iframe's *document* is grouped here.
// The renderer below replaces the whole document on every re-render
// (frame.srcdoc = ...), which silently destroys these bindings — so the
// renderer's 'load' handler calls this again after each render.
function bindPreviewDocumentEvents() {
    initToolbarStateTracking();
    initPreviewSelectionTracking();
}


/* =========================================================================
   3. TWO-WAY PREVIEW RENDERER  (textarea <-> editable iframe)
   ========================================================================= */

(function () {
    const input = document.getElementById('html-input');
    const frame = document.getElementById('render-frame');
    if (!input || !frame) return;

    let inputTimer = null;
    let frameTimer = null;

    function renderFromInput() {
        frame.srcdoc = input.value;
    }

    input.addEventListener('input', function () {
        clearTimeout(inputTimer);
        inputTimer = setTimeout(renderFromInput, 200);
    });

    frame.addEventListener('load', function () {
        const doc = frame.contentDocument;
        if (!doc) return;

        try { doc.designMode = 'on'; }          // makes the whole preview editable
        catch (e) { return; }

        doc.addEventListener('input', function () {
            clearTimeout(frameTimer);
            frameTimer = setTimeout(function () {
                // assigning .value does NOT fire the textarea 'input' event,
                // so this never loops back into renderFromInput()
                input.value = serialize(doc);
            }, 200);
        });

        // srcdoc created a brand-new document — re-attach the document-level
        // toolbar bindings (selection tracking + button active states)
        bindPreviewDocumentEvents();
    });

    function serialize(doc) {
        const dt = doc.doctype ? '<!DOCTYPE ' + doc.doctype.name + '>\n' : '';
        return dt + doc.documentElement.outerHTML;
    }

    // initial paint
    renderFromInput();
})();

function syncPreviewToInput(doc) {
    // Write the edited markup back to the source textarea, without firing
    // any input listener that re-renders the preview (that would destroy
    // the user's selection mid-editing)
    $('#html-input').val(doc.documentElement.outerHTML);
}


/* =========================================================================
   4. PREVIEW CONTROLS  (device toggle / mobile width / zoom)
   ========================================================================= */

function initPreviewControls() {
    // Seed state from the controls so the UI and state can't disagree
    // (Firefox restores form values across F5)
    previewState.zoom = parseInt($('#zoom-select').val(), 10) || 100;
    previewState.mobileWidth = parseInt($('#mobile-width-select').val(), 10) || 375;

    $('#device-toggle').off('click.preview').on('click.preview', 'button[data-device]', function () {
        $('#device-toggle button[data-device]').removeClass('active');
        $(this).addClass('active');
        previewState.device = $(this).data('device');

        // The width picker only makes sense in mobile view
        $('#mobile-width-select').toggleClass('d-none', previewState.device !== 'mobile');

        applyPreviewFrame();
    });

    $('#mobile-width-select').off('change.preview').on('change.preview', function () {
        previewState.mobileWidth = parseInt($(this).val(), 10) || 375;
        applyPreviewFrame();
    });

    $('#zoom-select').off('change.preview').on('change.preview', function () {
        previewState.zoom = parseInt($(this).val(), 10) || 100;
        applyPreviewFrame();
    });

    applyPreviewFrame();
}

function applyPreviewFrame() {
    var $stage = $('#frame-stage');
    var $frame = $('#render-frame');
    if (!$stage.length || !$frame.length) return;

    var z = previewState.zoom / 100;
    var isMobile = previewState.device === 'mobile';

    // The stage is the visible box. Desktop stays fluid (100%) so it tracks
    // the panel with no measuring; mobile is the device width times zoom.
    // % <-> px width values interpolate, so the toggle animates smoothly.
    $stage.css('width', isMobile
        ? (previewState.mobileWidth * z) + 'px'
        : '100%');

    // Mobile keeps an honest viewport: the email is laid out at exactly the
    // chosen device width and scaled visually, so its media queries behave
    // as they would on the real device. Desktop lays out oversized/undersized
    // and scales back so the visible box always fills the stage exactly.
    $frame.css({
        'width': isMobile ? previewState.mobileWidth + 'px' : (100 / z) + '%',
        'height': (PREVIEW_HEIGHT / z) + 'px',
        'transform': 'scale(' + z + ')',
        'transform-origin': 'top left'
    });
}


/* =========================================================================
   5. TEMPLATE OFFCANVAS
   ========================================================================= */

$('#open-templates-oc').on('click', function () {
    $('#template-oc').offcanvas('show');
});

function buildTemplateOffCanvas() {
    const toDataUri = function (base64Str) {
        return base64Str.startsWith('data:')
            ? base64Str
            : `data:image/png;base64,${base64Str}`;
    };

    const templates = [
        {
            containerId: '#template-generic',
            key: 'generic',
            title: 'Generic Email',
            description: 'A simple, flexible email for general customer communication.',
            asset: email_generic_asset_base64
        },
        {
            containerId: '#template-table',
            key: 'table',
            title: 'Table Email',
            description: 'Presents structured information to the customer in a clear tabular layout.',
            asset: email_asset_table_base64
        },
        {
            containerId: '#template-timeline',
            key: 'timeline',
            title: 'Timeline Email',
            description: 'Sent to the customer when a new order is received and being validated. Includes the order status timeline.',
            asset: email_timeline_asset_base64
        }
    ];

    templates.forEach(function (template) {
        const $container = $(template.containerId);
        $container.empty(); // rebuild cleanly each time the offcanvas is populated

        const $thumb = $('<div class="template-thumb-card"></div>')
            .append($('<img class="template-thumb-img" />').attr({ src: toDataUri(template.asset), alt: template.title }));

        const $info = $('<div class="template-info"></div>')
            .append($('<div class="template-title"></div>').text(template.title))
            .append($('<p class="template-desc"></p>').text(template.description))
            .append(
                $('<div class="template-actions"></div>')
                    .append($(`<button type="button" class="btn btn-abz btn-abz-primary use-template" data-template="${template.key}">Use template</button>`))
            );

        $container.append($thumb, $info);
    });
}

$(document).on('click', '.use-template', function () {
    const templates = {
        'generic': email_generic_html,
        'table': email_table_html,
        'timeline': email_timeline_html
    };

    let templateKey = $(this).attr('data-template');

    if (templates[templateKey]) {
        let $input = $('#html-input');
        $input.val(templates[templateKey]);
        let nativeInput = $input[0];
        if (nativeInput) {
            let event = new Event('input', { bubbles: true, cancelable: true });
            nativeInput.dispatchEvent(event);
        }
    }
    $('#html-input').trigger('keyup')
});


/* =========================================================================
   6. FORMATTING TOOLBAR  (bold / italic / underline)
   ========================================================================= */

function initFormattingToolbar() {
    const commands = [
        { btn: '#bold-btn', command: 'bold' },
        { btn: '#italic-btn', command: 'italic' },
        { btn: '#underline-btn', command: 'underline' }
    ];

    commands.forEach(function (item) {
        $(item.btn)
            .off('mousedown.fmt click.fmt')
            // preventDefault on mousedown so the button doesn't take focus —
            // otherwise the user's text selection in the iframe collapses
            // before the click ever fires and the command has nothing to format
            .on('mousedown.fmt', function (e) {
                e.preventDefault();
            })
            .on('click.fmt', function () {
                applyFormatting(item.command);
            });
    });
}

function applyFormatting(command) {
    const iframe = document.getElementById('render-frame');
    if (!iframe || !iframe.contentDocument) return;

    const doc = iframe.contentDocument;

    if (doc.designMode !== 'on') {
        doc.designMode = 'on';
    }

    iframe.contentWindow.focus();
    doc.execCommand(command, false, null);

    syncPreviewToInput(doc);
}

// Highlights the toolbar buttons to match the formatting at the cursor.
// Binds to the iframe document — re-attached after every render via
// bindPreviewDocumentEvents().
function initToolbarStateTracking() {
    const iframe = document.getElementById('render-frame');
    if (!iframe || !iframe.contentDocument) return;

    $(iframe.contentDocument).off('selectionchange.fmt').on('selectionchange.fmt', function () {
        const doc = iframe.contentDocument;
        $('#bold-btn').toggleClass('active', doc.queryCommandState('bold'));
        $('#italic-btn').toggleClass('active', doc.queryCommandState('italic'));
        $('#underline-btn').toggleClass('active', doc.queryCommandState('underline'));
    });
}


/* =========================================================================
   7. LINK TOOL
   ========================================================================= */

function initLinkTool() {
    // Snapshot the iframe selection before the dropdown steals focus.
    // mousedown fires before Bootstrap's toggle, so the selection is still live.
    $('#link-btn').off('mousedown.link').on('mousedown.link', function () {
        savedLinkRange = getPreviewSelectionRange();
    });

    $('#link-btn').closest('.dropdown')
        .off('shown.bs.dropdown.link')
        .on('shown.bs.dropdown.link', function () {
            $('#link-url-input').trigger('focus');
        });

    // Swap the placeholder to match the chosen link type
    $('input[name="link-type"]').off('change.link').on('change.link', function () {
        const isEmail = $(this).val() === 'email';
        $('#link-url-input').attr('placeholder', isEmail ? 'name@example.com' : 'https://example.com');
    });

    $('#apply-link-btn').off('click.link').on('click.link', applyLink);

    $('#link-url-input').off('keydown.link').on('keydown.link', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            applyLink();
        }
    });
}

function getPreviewSelectionRange() {
    const win = $('#render-frame').prop('contentWindow');
    if (!win) return null;

    const sel = win.getSelection();
    return (sel && sel.rangeCount > 0 && !sel.isCollapsed)
        ? sel.getRangeAt(0).cloneRange()
        : null;
}

function applyLink() {
    const $frame = $('#render-frame');
    const doc = $frame.prop('contentDocument');
    const win = $frame.prop('contentWindow');
    if (!doc || !win) return;

    const value = $.trim($('#link-url-input').val());
    if (!value) return;

    const isEmail = $('input[name="link-type"]:checked').val() === 'email';

    let href;
    if (isEmail) {
        href = value.startsWith('mailto:') ? value : 'mailto:' + value;
    } else {
        // Prepend a protocol if the user typed a bare domain, otherwise
        // the email client resolves it relative to nothing and it breaks
        href = /^(https?:|mailto:|tel:)/i.test(value) ? value : 'https://' + value;
    }

    if (doc.designMode !== 'on') doc.designMode = 'on';
    win.focus();

    const sel = win.getSelection();
    if (savedLinkRange) {
        sel.removeAllRanges();
        sel.addRange(savedLinkRange);
    }

    if (sel.rangeCount > 0 && !sel.isCollapsed) {
        // Text was selected — wrap it in the link
        doc.execCommand('createLink', false, href);
    } else {
        // Nothing selected — insert the link with the typed value as its text
        const linkText = isEmail ? href.replace(/^mailto:/, '') : value;
        const linkHtml = $('<a>').attr('href', href).text(linkText)[0].outerHTML;
        doc.execCommand('insertHTML', false, linkHtml);
    }

    syncPreviewToInput(doc);

    // Reset and close
    savedLinkRange = null;
    $('#link-url-input').val('');
    $('#link-btn').dropdown('hide');
}


/* =========================================================================
   8. FONT SIZE TOOL + PREVIEW SELECTION TRACKING
   ========================================================================= */

// Keeps savedSelectionRange pointing at whatever the user highlighted last.
// selectionchange only fires while the iframe has focus, so clicking the
// spinner arrows (focus in the parent page) can't disturb the saved target.
// Binds to the iframe document — re-attached after every render via
// bindPreviewDocumentEvents().
function initPreviewSelectionTracking() {
    const doc = $('#render-frame').prop('contentDocument');
    if (!doc) return;

    $(doc).off('selectionchange.tools').on('selectionchange.tools', function () {
        const sel = doc.getSelection();

        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
            // A real highlight — this is now the toolbar's target
            savedSelectionRange = sel.getRangeAt(0).cloneRange();
        } else {
            // User clicked to place a bare cursor — drop the old target so
            // the arrows can't restyle text that's no longer highlighted
            savedSelectionRange = null;
        }
    });
}

function initFontSizeTool() {
    $('#font-size')
        .off('change.font keydown.font')
        .on('change.font', function () {
            applyFontSize(false); // spinner/typing: leave focus in the input
        })
        .on('keydown.font', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                applyFontSize(true); // Enter: user is done, return focus to the preview
            }
        });
}

function applyFontSize(refocusPreview) {
    const $frame = $('#render-frame');
    const doc = $frame.prop('contentDocument');
    const win = $frame.prop('contentWindow');
    if (!doc || !win || !savedSelectionRange) return;

    const px = parseInt($('#font-size').val(), 10);
    if (!px || px < 1 || px > 200) return;

    if (doc.designMode !== 'on') doc.designMode = 'on';

    const sel = win.getSelection();
    try {
        sel.removeAllRanges();
        sel.addRange(savedSelectionRange.cloneRange());
    } catch (e) {
        // The saved range pointed into a document that has since been
        // re-rendered — nothing valid to restyle
        savedSelectionRange = null;
        return;
    }
    if (sel.rangeCount === 0 || sel.isCollapsed) return;

    // execCommand only understands sizes 1–7, so stamp the selection with
    // the marker size 7, then swap the generated <font> tags for real
    // pixel-sized spans (email clients need inline px, not <font size>)
    doc.execCommand('fontSize', false, '7');

    const newSpans = [];
    $(doc).find('font[size="7"]').each(function () {
        const $span = $('<span></span>').css('font-size', px + 'px').html($(this).html());
        $(this).replaceWith($span);
        newSpans.push($span[0]);
    });

    // Re-select the new spans; the selectionchange tracker then adopts this
    // rebuilt range as the current target, so repeated arrow presses keep working
    if (newSpans.length) {
        const range = doc.createRange();
        range.setStartBefore(newSpans[0]);
        range.setEndAfter(newSpans[newSpans.length - 1]);
        sel.removeAllRanges();
        sel.addRange(range);
        savedSelectionRange = range.cloneRange();
    }

    syncPreviewToInput(doc);

    if (refocusPreview) win.focus();
}


/* =========================================================================
   9. SOURCE ANALYSIS  (extract colours / images / variables from the HTML)
   ========================================================================= */

// Re-scan the source whenever the user types in the textarea
$('#html-input').on('keyup', function () {
    buildColourTags(extractHexColoursFromHTML($(this).val()));
    buildImgTags(extractImagesFromHTML($(this).val()));
    buildVarTags(extractDistinctBraceElements($(this).val()));
});

function extractHexColoursFromHTML(htmlString) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, 'text/html');

    // Strict regex to capture only 3, 4, 6, or 8-character hex codes
    const hexRegex = /#([0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})\b/g;
    const uniqueColours = new Set();

    const styledElements = doc.querySelectorAll('[style]');

    styledElements.forEach(element => {
        const styleAttr = element.getAttribute('style');
        const matches = styleAttr.match(hexRegex);

        if (matches) {
            matches.forEach(colour => {
                let cleanColour = colour.trim().toUpperCase();

                // Expand shorthand 3-character hex (#FFF -> #FFFFFF)
                if (cleanColour.length === 4) {
                    cleanColour = '#' + cleanColour[1] + cleanColour[1] +
                        cleanColour[2] + cleanColour[2] +
                        cleanColour[3] + cleanColour[3];
                }
                // Expand shorthand 4-character hex with alpha (#F00F -> #FF0000FF)
                else if (cleanColour.length === 5) {
                    cleanColour = '#' + cleanColour[1] + cleanColour[1] +
                        cleanColour[2] + cleanColour[2] +
                        cleanColour[3] + cleanColour[3] +
                        cleanColour[4] + cleanColour[4];
                }

                uniqueColours.add(cleanColour);
            });
        }
    });
    // Returns a plain array of strings: ["#FFFFFF", "#009CC7", ...]
    return Array.from(uniqueColours);
}

function extractImagesFromHTML(htmlString) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, 'text/html');

    const imgElements = doc.querySelectorAll('img');
    const uniqueImages = new Map(); // keyed by src so duplicates are still dropped

    imgElements.forEach(img => {
        const src = img.getAttribute('src');

        if (src && src.trim() !== '' && !uniqueImages.has(src.trim())) {
            uniqueImages.set(src.trim(), {
                src: src.trim(),
                alt: (img.getAttribute('alt') || '').trim()
            });
        }
    });

    return Array.from(uniqueImages.values()); // [{ src, alt }, ...]
}

function extractDistinctBraceElements(text) {
    const braceRegex = /{[^}]+}/g;
    const matches = text.match(braceRegex);

    if (!matches) return [];

    // Filter out matches that contain a colon (indicating CSS style rules)
    const filteredMatches = matches.filter(match => !match.includes(':'));

    // Return unique/distinct matches
    return Array.from(new Set(filteredMatches));
}


/* =========================================================================
   10. SIDE-PANEL TAG BUILDERS  (colour pills, image cards, variable tags)
       + IMAGE UPLOAD  (dropzone -> tags)
   ========================================================================= */

function buildColourTags(colours) {
    $('#colour-count').text(colours.length);
    if (colours.length == 0) {
        $('#colour-tag-space-empty').removeClass('d-none');
        $('#colour-tag-space').addClass('d-none');
    }
    else {
        $('#colour-tag-space-empty').addClass('d-none');
        // Clear out the space first so it doesn't duplicate if called multiple times
        $('#colour-tag-space').empty().removeClass('d-none');

        $.each(colours, function (index, value) {
            // Normalize the text label (e.g., handles gradient or "Brand" strings nicely)
            let labelText = value;

            // Inline styles to handle standard hex codes vs a gradient property string
            let visualStyle = value.toLowerCase().includes('gradient')
                ? `background: ${value};`
                : `background-color: ${value};`;

            $('#colour-tag-space').append(`
            <div class="colour-frame-pill">
                <span class="colour-badge-circle" style="${visualStyle}"></span>
                <span class="colour-label-text">${labelText}</span>
            </div>
        `);
        });
    }
}

function buildImgTags(extractedImages) {
    const extracted = Array.isArray(extractedImages) ? extractedImages : [];

    const $container = $('#img-tag-container');
    $container.empty();

    const uploadedKeys = {};

    // 1. Uploaded images — removable only via their times-circle icon
    images.forEach(function (img, index) {
        uploadedKeys[imageDedupeKey(img.src)] = true;

        const $card = $('<div class="image-preview-card uploaded-image-card"></div>')
            .attr('data-upload-index', index);
        $card.append($('<img class="preview-img-element" />').attr({ src: img.src, alt: img.alt }));
        $card.append($('<div class="image-name-label"></div>').text(img.alt));
        $card.append(
            '<button type="button" class="remove-image-tag" title="Remove image">' +
            '<i class="uil uil-times-circle"></i>' +
            '</button>'
        );

        $container.append($card);
    });

    // 2. Images found in the HTML source (skip any already shown as uploads)
    extracted.forEach(function (image) {
        // Support both the new {src, alt} objects and legacy plain strings
        const base64Str = typeof image === 'string' ? image : image.src;
        const altText = (typeof image === 'object' && image.alt) ? image.alt : 'Image';

        const imgSrc = base64Str.startsWith('data:') ? base64Str : `data:image/png;base64,${base64Str}`;
        if (uploadedKeys[imageDedupeKey(imgSrc)]) return;

        const $card = $('<div class="image-preview-card"></div>');
        $card.append($('<img class="preview-img-element" />').attr({ src: imgSrc, alt: altText }));
        $card.append($('<div class="image-name-label"></div>').text(altText));

        $container.append($card);
    });

    // 3. Static "+" actionable placeholder card at the end
    $container.append(`
        <div class="image-preview-card upload-trigger-card" id="trigger-image-modal">
            <div class="plus-icon-wrapper">
                <i class="uil uil-plus"></i>
            </div>
        </div>
    `);

    $('#trigger-image-modal').on('click', function () {
        $('#image-modal').modal('show');
    });
}

function buildVarTags(vars) {
    $('#var-count').text(vars.length);
    if (vars.length < 1) {
        $('#token-grid-empty').removeClass('d-none');
        $('#token-grid').addClass('d-none');
    }
    else {
        $('#token-grid-empty').addClass('d-none');
        // Clear out the grid first to avoid duplicating elements on re-runs
        $('#token-grid').empty().removeClass('d-none');
        vars.forEach(function (token) {
            $('#token-grid').append(`<span class="var-tag" data-clipboard-content="${token}">${token.replaceAll('{', '').replaceAll('}', '')}</span>`);
        });
    }
}

/* ---- Image upload: dropzone -> base64 tags ---- */

// Compare images by their base64 payload so differing MIME prefixes
// (or a missing data: prefix in the source HTML) don't defeat the dedupe
function imageDedupeKey(src) {
    return src.replace(/^data:[^,]*,/, '');
}

// Rebuild the image tag panel from the CURRENT source. The preview iframe
// syncs edits into the textarea without firing keyup, so re-extracting here
// (rather than caching the last keyup extraction) can't go stale.
function refreshImgTags() {
    buildImgTags(extractImagesFromHTML($('#html-input').val()));
}

function initImageUpload() {
    $('#add-images-btn').off('click.imgupload').on('click.imgupload', addDropzoneImagesToTags);

    // Uploaded tags can only be removed via their times-circle icon —
    // the card itself deliberately has no other removal path
    $(document).off('click.imgupload', '.remove-image-tag')
        .on('click.imgupload', '.remove-image-tag', function (e) {
            e.stopPropagation();

            const index = parseInt($(this).closest('.image-preview-card').attr('data-upload-index'), 10);
            if (!isNaN(index)) {
                images.splice(index, 1);
                refreshImgTags();
            }
        });
}

function getDropzoneInstance() {
    const el = document.getElementById('myAwesomeDropzone');
    if (!el) return null;
    if (el.dropzone) return el.dropzone; // set by Dropzone on init

    if (typeof Dropzone !== 'undefined') {
        try { return Dropzone.forElement(el); }
        catch (e) { /* not initialised — fall through */ }

        // Theme auto-init hasn't run; initialise it ourselves so the
        // Add Images button is never dead
        try {
            return new Dropzone(el, {
                url: el.getAttribute('action') || '/',
                autoProcessQueue: false
            });
        }
        catch (e) { /* Dropzone refused the element */ }
    }
    return null;
}

function addDropzoneImagesToTags() {
    const dz = getDropzoneInstance();
    if (!dz) return;

    // Only images Dropzone itself accepted (skips maxFilesize/maxFiles rejects)
    const files = dz.files.filter(function (file) {
        return file.accepted !== false && file.type && file.type.startsWith('image/');
    });

    function finalise() {
        dz.removeAllFiles(true);
        refreshImgTags();
        $('#image-modal').modal('hide');
    }

    if (!files.length) {
        finalise();
        return;
    }

    // Read every file as a base64 data URI; finalise once all reads settle
    let remaining = files.length;
    files.forEach(function (file) {
        const reader = new FileReader();

        reader.onload = function (e) {
            const dataUri = e.target.result;

            const alreadyAdded = images.some(function (img) { return img.src === dataUri; });
            if (!alreadyAdded) {
                images.push({
                    src: dataUri,
                    alt: file.name.replace(/\.[^.]+$/, '') // file name without extension
                });
            }

            if (--remaining === 0) finalise();
        };

        reader.onerror = function () {
            if (--remaining === 0) finalise();
        };

        try {
            reader.readAsDataURL(file);
        } catch (err) {
            // Unreadable File object — count it as settled so the modal
            // still closes and the queue still clears
            if (--remaining === 0) finalise();
        }
    });
}


/* =========================================================================
   11. ABZORB COLOUR TABLE  (DataTables)
   ========================================================================= */

function buildAbzColourTable(abzColours) {
    colourTable = $('#abz-colour-table')
        .on('preXhr.dt', function () {
            addTablePlaceHolder('abz-colour-table', 20, 15);
        })
        .DataTable({
            dom: "t",
            "drawCallback": function () {
                applyPaginationAndCount(this);
            },
            data: abzColours,
            "paging": true,
            "scrollY": '60vh',
            "pagingType": "simple",
            "language": {
                "info": "_START_ to _END_ of _TOTAL_ entries",
                lengthMenu: "_MENU_"
            },
            columns: [
                {
                    title: "Preview",
                    data: 'color',
                    width: "120px",
                    className: '',
                    render: function (data, type, row) {
                        return `<div style="display: flex; align-items: center;">
                <div class="colour-frame" style="background-color: ${data};"></div>
                <span style="padding-left: 10px;">${data}</span>
            </div>`;
                    }
                },
                {
                    title: "Name",
                    data: "name",
                    orderable: false,
                    className: 'text-center',
                    render: function (data, type, row) {
                        return `<div class="elipses-cell" style=max-width:"40px">${data}</div>`;
                    }
                },

            ],
            responsive: true,
            "pageLength": -1,
            destroy: true,
            initComplete: function () {
            },
        });
}

// Keep column widths correct when the table becomes visible inside a tab
$('.nav-item').on('click', function () {
    $.fn.dataTable.tables({ visible: true, api: true }).columns.adjust();
});


/* =========================================================================
   12. SEND EMAIL
   ========================================================================= */

$('#send-btn').on('click', function () {
    $.ajax({
        url: '/Email/SendEmailFromRenderer',
        type: "POST", // POST to handle large HTML template payloads safely
        data: {
            template: $('#html-input').val(),
            recipient: $('#email-address').val()
        },
        success: function (data) {
            console.log('Email sent successfully:', data);
            // Handle success UI updates here (e.g., alert, clear inputs, close modal)
        },
        error: function (xhr, status, error) {
            console.error('Error sending email:', error);
            // Handle failure UI states here
        }
    });
});


/* =========================================================================
   13. CLIPBOARD COPY + MISC UI EVENTS
   ========================================================================= */

// Modal openers
$('#add-colour-btn').on('click', function () {
    $('#add-colour-modal').modal('show');
});

$('#add-img-btn').on('click', function () {
    $('#image-modal').modal('show');
});

// Copy a detected colour pill's hex code
$(document).on('click', '.colour-frame-pill', function () {
    let hexCode = $(this).text().trim();
    navigator.clipboard.writeText(hexCode)
        .then(() => {
            toastr.success(`Copied ${hexCode} to clipboard`);
        })
});

// Copy a template variable token (with braces)
$(document).on('click', '.var-tag', function () {
    let variable = $(this).attr('data-clipboard-content');
    navigator.clipboard.writeText(variable)
        .then(() => {
            toastr.success(`Copied var:${variable} to clipboard`);
        })
});

// Copy the colour wheel's current hex value
$('#colour-info-section').on('click', function () {
    let hexCode = $('#hex-value').val();
    navigator.clipboard.writeText(hexCode)
        .then(() => {
            toastr.success(`Copied ${hexCode} to clipboard`);
        })
});

// Copy a hex code from the Abzorb colour table
$(document).on('click', '#abz-colour-table > tbody > tr', function () {
    let table = $('#abz-colour-table').DataTable();
    let rowData = table.row(this).data();
    let hexCode = rowData.color;
    navigator.clipboard.writeText(hexCode)
        .then(() => {
            toastr.success(`Copied ${hexCode} to clipboard`);
        })
});
$('#el-table-row').on('click', function () {
    let html = `<tr>
                        <td style="padding:20px 30px 30px;">

                            <table width="100%" cellpadding="0" cellspacing="0" border="0"
                                   style="border-collapse:collapse; font-size:16px; color:#333333;">

                                <tr>
                                    <td colspan="2" style="border-bottom:1px solid #cccccc;"></td>
                                </tr>
                                <tr>
                                    <td style="padding:15px 0; font-weight:bold;">Customer</td>
                                    <td align="right" style="padding:15px 0;">{CustomerName}</td>
                                </tr>
                                <tr>
                                    <td colspan="2" style="border-bottom:1px solid #cccccc;"></td>
                                </tr>

                                <tr>
                                    <td style="padding:15px 0; font-weight:bold;">Proposal ID</td>
                                    <td align="right" style="padding:15px 0;">{ProposalId}</td>
                                </tr>
                                <tr>
                                    <td colspan="2" style="border-bottom:1px solid #cccccc;"></td>
                                </tr>

                                <tr>
                                    <td style="padding:15px 0; font-weight:bold;">Send Contract to</td>
                                    <td align="right" style="padding:15px 0;">
                                        <a href="mailto:{EmailAddress}" style="color:#009cc7; text-decoration:none;">{EmailAddress}</a>
                                    </td>
                                </tr>
                                <tr>
                                    <td colspan="2" style="border-bottom:1px solid #cccccc;"></td>
                                </tr>

                                <tr>
                                    <td style="padding:15px 0; font-weight:bold;">Sort Code</td>
                                    <td align="right" style="padding:15px 0;">{SortCode}</td>
                                </tr>
                                <tr>
                                    <td colspan="2" style="border-bottom:1px solid #cccccc;"></td>
                                </tr>
                                <tr>
                                    <td style="padding:15px 0; font-weight:bold;">Account No.</td>
                                    <td align="right" style="padding:15px 0;">{AccountNo}</td>
                                </tr>
                                <tr>
                                    <td colspan="2" style="border-bottom:1px solid #cccccc;"></td>
                                </tr>

                            </table>

                        </td>
                    </tr>`;
    navigator.clipboard.writeText(html)
        .then(() => {
            toastr.success(`Copied table HTML to clipboard`);
        });
});
$('#el-button-row').on('click', function () {
    let html = ` <!-- BUTTON -->
                    <tr>
                        <td align="center" style="padding:30px 0;">

                            <!--[if mso]>
            <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml"
                href="https://abzorbportal.click2sign.co.uk:9000/Home/ManagePACRequests"
                style="height:50px;v-text-anchor:middle;width:420px;"
                arcsize="8%" stroke="f" fillcolor="#009cc7">
                <w:anchorlock/>
                <center style="color:#ffffff;font-family:Arial;font-size:16px;font-weight:bold;">
                    Go To PAC
                </center>
            </v:roundrect>
            <![endif]-->
                            <!--[if !mso]><!-- -->
                            <a href="https://abzorbportal.click2sign.co.uk:9000/Home/ManagePACRequests"
                               target="_blank"
                               style="display:inline-block; width:420px; height:50px;
                      line-height:50px; background-color:#009cc7;
                      color:#ffffff; font-size:16px; font-weight:bold;
                      text-align:center; text-decoration:none; border-radius:5px;">
                                Go To PAC
                            </a>
                            <!--<![endif]-->

                        </td>
                    </tr>`;
    navigator.clipboard.writeText(html)
        .then(() => {
            toastr.success(`Copied table HTML to clipboard`);
        });
});
$('#el-header-row').on('click', function () {
    let html = `<tr>
    <td>
        <img src="{abzorbGradient}" width="600" height="10" style="display:block;" alt="">
    </td>
</tr>

<!-- TITLE -->
<tr>
    <td align="center" style="padding:30px 30px 20px;">
        <table width="540" cellpadding="0" cellspacing="0" border="0">
            <tr>
                <td style="font-size:30px; line-height:40px; font-weight:bold; color:#bc1970; margin-left: 10px">
                    {title}
                </td>
            </tr>
        </table>
    </td>
</tr>

<tr>
    {introWrapper}
</tr>

`;
    navigator.clipboard.writeText(html)
        .then(() => {
            toastr.success(`Copied table HTML to clipboard`);
        });
});
$('#el-footer-row').on('click', function () {
    let html = `<!-- SIGNATURE -->
<tr>
    <td style="padding:10px 30px 40px; font-size:20px; line-height:30px;">
        Kind Regards,<br />
        <strong style="color:#BC1970; padding-top:10px">{sender}</strong>
    </td>
</tr>

<!-- LOGO -->
<tr>
    <td style="padding:0 30px 30px;">
        <img src="{abzorbLogo}" width="250" height="71" style="display:block;" alt="">
    </td>
</tr>

<!-- FOOTER -->
<tr>
    <td style="padding:0 30px 60px; font-size:18px; line-height:27px; color:#0b0a1a;">
        <p style="margin:0;">
            Armytage Road  <span style="color:#BC1970;font-weight:bold;">|</span>
            Brighouse  <span style="color:#BC1970;font-weight:bold;">|</span>
            HD6 1QF
        </p>
        <p style="margin:0; font-weight:bold; color:#009cc7;">01484 405 300</p>
        <p style="margin:0;">
            <a href="https://www.abzorb.co.uk/" style="color: #BC1970; ">
                www.abzorb.co.uk
            </a>
        </p>
        <p style="margin-top:10px;">
            Connect with Abzorb on
            <a href="https://twitter.com/bzorb" style="color:#009cc7;">X</a>
            and
            <a href="https://www.linkedin.com/company/abzorb/mycompany/" style="color:#009cc7;">LinkedIn</a>

        </p>
        <p style="font-weight:bold; font-size:22px; margin-top:10px;">
            Simplifying Business Communications
        </p>
        <p style="font-size:14px; line-height:21px; margin-top:20px; color:#373745;">
            <strong>Please note calls may be recorded for training and quality purposes.</strong><br />
            ​This email and any file transmitted with it is confidential and may also be legally privileged. It is intended solely for the use of the entity or the individual to whom it is addressed. If you are not the intended recipient, please advise the sender immediately and delete the message without copying, distributing or disclosing its contents to any other person. Whilst this message has been checked for all known viruses by Abzorb Systems Ltd, we cannot accept liability for any damage sustained as a result of software viruses. We advise that you carry out your own virus checks before opening any attachment.
        </p>
    </td>
</tr>
`;
    navigator.clipboard.writeText(html)
        .then(() => {
            toastr.success(`Copied table HTML to clipboard`);
        });
});
