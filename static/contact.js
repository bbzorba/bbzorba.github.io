(function () {
    var form = document.getElementById('contact-form');
    var notice = document.getElementById('form-notice');
    var button = document.getElementById('send');

    function show(kind, text, link) {
        notice.className = 'notice ' + kind;
        notice.textContent = text;
        if (link) {
            var a = document.createElement('a');
            a.href = link.href;
            a.textContent = link.text;
            notice.appendChild(a);
            notice.appendChild(document.createTextNode('.'));
        }
    }

    form.addEventListener('submit', function (e) {
        e.preventDefault();
        var field = function (n) { return form.elements.namedItem(n).value; };
        var data = {
            name: field('name'),
            email: field('email'),
            message: field('message'),
            _honey: field('_honey'),
            _subject: 'Website message from ' + field('name'),
            _replyto: field('email')
        };
        if (data.name.length > 200 || data.email.length > 254 || data.message.length > 10000) {
            show('err', 'Message is too long.');
            return;
        }
        button.disabled = true;
        button.textContent = 'Sending…';

        fetch('https://formsubmit.co/ajax/bbzorba@hotmail.com', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify(data)
        }).then(function (r) { return r.json(); }).then(function (res) {
            if (String(res.success) !== 'true') { throw new Error(res.message || 'not sent'); }
            show('ok', 'Thank you! Your message has been sent.');
            form.reset();
        }).catch(function () {
            var mail = 'mailto:bbzorba@hotmail.com?subject=' + encodeURIComponent(data._subject) +
                '&body=' + encodeURIComponent(data.message + '\n\n' + data.name + ' <' + data.email + '>');
            show('err', 'Sorry, the message could not be sent right now. ',
                { href: mail, text: 'Send it with your mail app instead' });
        }).finally(function () {
            button.disabled = false;
            button.textContent = 'Send message';
        });
    });
})();
